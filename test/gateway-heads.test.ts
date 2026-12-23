// What the Pi and the page see of each other's heads (`gateway-heads.ts`).

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { describe, it } from "node:test";
import { GatewayHeads, statusOf } from "../gateway-heads.ts";

const ORIGIN = "http://127.0.0.1:50001";
const TARGET = "https://pi.example.com";
const TOKEN = "sign-in-1.real-secret";
const heads = new GatewayHeads(ORIGIN, new URL(TARGET), randomBytes(32));
const standIn = heads.standInOf(TOKEN);

describe("the stand-in", () => {
	it("has the sign-in's id and nothing of its secret", () => {
		assert.match(standIn, /^sign-in-1\.[\w-]{43}$/);
		assert.equal(heads.standInOf("all-secret").includes("all-secret"), false);
	});

	it("is another at another gateway", () => {
		assert.notEqual(new GatewayHeads(ORIGIN, new URL(TARGET), randomBytes(32)).standInOf(TOKEN), standIn);
	});
});

describe("a request's headers", () => {
	it("name the Pi, and lose the gateway's cookie and an access token of the page's own", () => {
		const from = {
			host: "127.0.0.1:50001",
			origin: ORIGIN,
			referer: `${ORIGIN}/w/x`,
			cookie: "pi-switchboard=x",
			"cf-access-token": "forged",
			accept: "text/html",
		};
		assert.deepEqual(heads.toPi(from, { token: TOKEN }), {
			host: "pi.example.com",
			origin: TARGET,
			referer: `${TARGET}/w/x`,
			accept: "text/html",
		});
	});

	it("carry the real sign-in in the stand-in's place, and Cloudflare's token", () => {
		const from = { authorization: `Bearer ${standIn}`, "sec-websocket-protocol": `pi-roam, pi.token.${standIn}` };
		const headers = heads.toPi(from, { token: TOKEN, accessToken: "access-1" });
		assert.equal(headers?.authorization, `Bearer ${TOKEN}`);
		assert.equal(headers?.["sec-websocket-protocol"], `pi-roam, pi.token.${TOKEN}`);
		assert.equal(headers?.["cf-access-token"], "access-1");
	});

	it("get no sign-in the page didn't send", () => {
		assert.equal(heads.toPi({}, { token: TOKEN })?.authorization, undefined);
	});

	it("are refused with any other sign-in, the real one too", () => {
		for (const from of [
			{ authorization: `Bearer ${TOKEN}` },
			{ authorization: "Basic eA==" },
			{ authorization: "" },
			{ "sec-websocket-protocol": `pi-roam, pi.token.${TOKEN}` },
			{ "sec-websocket-protocol": `pi.token.${standIn}, pi.token.other` },
		]) {
			assert.equal(heads.toPi(from, { token: TOKEN }), undefined, JSON.stringify(from));
		}
	});

	it("lose what is one connection's alone, never what says where the body ends", () => {
		const from = {
			connection: "keep-alive, X-Hop, Content-Length",
			"x-hop": "1",
			te: "trailers",
			"content-length": "5",
		};
		assert.deepEqual(heads.toPi(from, { token: TOKEN }), { host: "pi.example.com", "content-length": "5" });
		const chunked = heads.toPi({ connection: "transfer-encoding", "transfer-encoding": "chunked" }, { token: TOKEN });
		assert.equal(chunked?.["transfer-encoding"], "chunked");
	});
});

describe("an answer's headers", () => {
	it("name the gateway where the Pi names itself, not an origin that starts like it", () => {
		const others = "https://pi.example.com.evil https://pi.example.com:8443 https://pi.example.community";
		const from = {
			"content-security-policy": `script-src ${TARGET}/_chord/; connect-src 'self' wss://pi.example.com ${others}`,
			location: `${TARGET}/w/x`,
		};
		assert.deepEqual(heads.toPage(from), {
			"content-security-policy": `script-src ${ORIGIN}/_chord/; connect-src 'self' ws://127.0.0.1:50001 ${others}`,
			location: `${ORIGIN}/w/x`,
		});
	});

	it("never carry the sign-in a hostile Pi chose as the WebSocket's protocol", () => {
		assert.equal(
			heads.toPage({ "sec-websocket-protocol": `pi.token.${TOKEN}` })["sec-websocket-protocol"],
			undefined,
		);
		assert.equal(heads.toPage({ "sec-websocket-protocol": "pi-roam" })["sec-websocket-protocol"], "pi-roam");
	});

	it("keep out the Pi's cookies and what speaks for its host", () => {
		const from = { "set-cookie": ["a=b"], "strict-transport-security": "max-age=1", etag: '"x"' };
		assert.deepEqual(heads.toPage(from), { etag: '"x"' });
	});
});

describe("an answer's status", () => {
	it("is none outside 200 to 599", () => {
		const of = (statusCode: number) => statusOf({ statusCode } as IncomingMessage);
		for (const status of [200, 304, 404, 599]) assert.equal(of(status), status);
		for (const status of [0, 99, 101, 199, 600, 999]) assert.equal(of(status), undefined);
	});
});
