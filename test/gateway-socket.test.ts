// The gateway's WebSocket side (`gateway-socket.ts`): bytes both ways, the Pi's refusals, and either side leaving.

import assert from "node:assert/strict";
import { once } from "node:events";
import type { Socket } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import { accepting, GatewayPage, headOf, TOKEN, textOf } from "./support/gateway-page.ts";

let page: GatewayPage;
/** What a page's handshake carries beside a WebSocket's own headers. */
let headers: Readonly<Record<string, string>>;

beforeEach(async () => {
	page = await GatewayPage.open();
	headers = { cookie: await page.cookie(), origin: page.gateway.origin };
});

afterEach(() => page.close());

describe("a WebSocket", () => {
	it("carries bytes both ways, with the real sign-in", async () => {
		const protocol = `pi-roam, pi.token.${await page.signIn(headers.cookie!)}`;
		const { status, socket } = await page.socket({ ...headers, "sec-websocket-protocol": protocol });
		assert.equal(status, 101);
		socket!.write("ping");
		assert.equal(String((await once(socket!, "data"))[0]), "ping");
		assert.equal(page.seen.at(-1)!.headers["sec-websocket-protocol"], `pi-roam, pi.token.${TOKEN}`);
		assert.equal(page.seen.at(-1)!.headers["cf-access-token"], "access-1");
	});

	it("passes on what came with the Pi's answer, and all the Pi sent before it closed", async () => {
		const last = "x".repeat(5_000_000);
		page.upgrade = (request, remote) => {
			remote.write(`${accepting(request)}first `);
			remote.end(last);
		};
		const { socket } = await page.socket(headers);
		assert.equal((await textOf(socket!)) === `first ${last}`, true);
	});

	it("still brings what the Pi answers to a page that said its last", async () => {
		const { socket } = await page.socket(headers);
		socket!.end("bye");
		assert.equal(await textOf(socket!), "bye");
	});

	it("ends at the Pi when the page leaves", async () => {
		const joined = Promise.withResolvers<Socket>();
		page.upgrade = (request, remote) => {
			remote.write(accepting(request));
			joined.resolve(remote);
		};
		const { socket } = await page.socket(headers);
		const ended = once((await joined.promise).resume(), "end");
		socket!.destroy();
		await ended;
	});
});

describe("a handshake", () => {
	it("gets the Pi's refusal, a 502 for one that is none", async () => {
		for (const [answered, status] of [
			["403", 403],
			["099", 502],
			["999", 502],
		] as const) {
			page.upgrade = (_request, remote) => remote.end(`HTTP/1.1 ${answered} No\r\nContent-Length: 0\r\n\r\n`);
			assert.equal((await page.socket(headers)).status, status);
		}
		page.upgrade = (_request, remote) => remote.destroy();
		assert.equal((await page.socket(headers)).status, 502);
	});

	it("tells of Cloudflare Access's refusal", async () => {
		page.upgrade = (_request, remote) =>
			remote.end('HTTP/1.1 401 No\r\nWWW-Authenticate: Bearer resource_metadata="x"\r\nContent-Length: 0\r\n\r\n');
		assert.equal((await page.socket(headers)).status, 503);
		assert.deepEqual(page.refused, ["access-1"]);
	});

	it("is refused with a body, by another method or for another protocol", async () => {
		const upgrade = { ...headers, connection: "Upgrade" };
		for (const head of [
			headOf(page, "GET /chord", { ...upgrade, upgrade: "websocket", "content-length": "5" }),
			headOf(page, "GET /chord", { ...upgrade, upgrade: "websocket", "transfer-encoding": "chunked" }),
			headOf(page, "POST /chord", { ...upgrade, upgrade: "websocket" }),
			headOf(page, "GET /chord", { ...upgrade, upgrade: "h2c" }),
		]) {
			const socket = await page.write(head);
			assert.match(await textOf(socket), /^HTTP\/1\.1 400 /);
		}
		assert.deepEqual(page.seen, []);
	});

	it("ends at the Pi when the page leaves before it is answered", async () => {
		const asked = Promise.withResolvers<Socket>();
		page.upgrade = (_request, remote) => asked.resolve(remote);
		const socket = await page.write(
			headOf(page, "GET /chord", { ...headers, connection: "Upgrade", upgrade: "websocket" }),
		);
		const ended = once((await asked.promise).resume(), "end");
		socket.end();
		await ended;
	});
});
