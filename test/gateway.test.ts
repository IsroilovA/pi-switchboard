// The gateway whole (`gateway.ts`): the app's way in, who is turned away before anything reaches the Pi, and that nothing
// goes on for a page or a gateway that is gone.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Socket } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { GatewayCredentials } from "../gateway-heads.ts";
import { GatewayPage, headOf, TOKEN } from "./support/gateway-page.ts";

let page: GatewayPage;

beforeEach(async () => {
	page = await GatewayPage.open();
});

afterEach(() => page.close());

describe("the app's way in", () => {
	it("exchanges a pass once for one cookie, with a 204", async () => {
		const pass = page.passPath();
		const { status, headers } = await page.ask(pass);
		assert.equal(status, 204);
		assert.equal(headers["set-cookie"]?.length, 1);
		assert.equal((await page.ask(pass)).status, 403);
	});

	it("signs the page in with a stand-in, at Pi Roam's path and its old one", async () => {
		const cookie = await page.cookie();
		const standIn = await page.signIn(cookie);
		assert.match(standIn, /^sign-in-1\./);
		assert.equal(standIn.includes("real-secret"), false);
		const old = await page.ask("/_p4/sign-in/radius/", { method: "POST", headers: { cookie } });
		assert.deepEqual(JSON.parse(old.body), { token: standIn });
		assert.equal(page.connections, 0, "the Pi isn't asked");
		await page.ask("/x", { headers: { cookie, authorization: `Bearer ${standIn}` } });
		assert.equal(page.seen[0]!.headers.authorization, `Bearer ${TOKEN}`);
	});

	it("sends a page whose cookie ended to where the app opens it anew", async () => {
		const answer = await page.ask("/w/x?view=y", { headers: { "sec-fetch-mode": "navigate" } });
		assert.equal(answer.status, 302);
		const location = new URL(answer.headers.location!);
		assert.notEqual(location.origin, page.gateway.origin);
		assert.equal(location.pathname, "/pi/forward");
		assert.equal(location.searchParams.get("path"), "/w/x?view=y");
	});
});

describe("who is turned away", () => {
	it("is a request without the cookie, of another site, or with another sign-in", async () => {
		const cookie = await page.cookie();
		const pass = new URL(page.gateway.pass());
		const { status: foreignPass } = await page.ask(pass.pathname + pass.search, {
			headers: { host: "evil.example" },
		});
		assert.equal(foreignPass, 403);
		assert.equal((await page.ask("/")).status, 401);
		assert.equal((await page.ask("/_pi-roam/sign-in/radius/", { method: "POST" })).status, 401);
		assert.equal((await page.ask("/", { headers: { cookie, "sec-fetch-site": "same-site" } })).status, 403);
		assert.equal((await page.ask("/", { headers: { cookie, authorization: `Bearer ${TOKEN}` } })).status, 401);
		assert.equal(page.connections, 0);
	});

	it("is a WebSocket without the cookie, the page's origin or its sign-in", async () => {
		const cookie = await page.cookie();
		const { origin } = page.gateway;
		assert.equal((await page.socket({ origin })).status, 401);
		assert.equal((await page.socket({ cookie })).status, 403);
		assert.equal((await page.socket({ cookie, origin: "https://evil.example" })).status, 403);
		const real = { "sec-websocket-protocol": `pi-roam, pi.token.${TOKEN}` };
		assert.equal((await page.socket({ cookie, origin, ...real })).status, 401);
		assert.equal(page.connections, 0);
	});

	it("is a request naming a whole address", async () => {
		const socket = await page.write(headOf(page, "GET http://evil.example/", { cookie: await page.cookie() }));
		assert.match(String((await once(socket, "data"))[0]), /^HTTP\/1\.1 400 /);
		assert.equal(page.connections, 0);
	});

	it("is everyone while the person has to sign in", async () => {
		const cookie = await page.cookie();
		page.credentials = async () => undefined;
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 503);
		assert.equal((await page.ask("/_pi-roam/sign-in/radius/", { method: "POST", headers: { cookie } })).status, 503);
		assert.equal((await page.socket({ cookie, origin: page.gateway.origin })).status, 503);
		page.credentials = async () => Promise.reject(new Error("the vault"));
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 502);
		assert.equal((await page.socket({ cookie, origin: page.gateway.origin })).status, 502);
		assert.equal(page.connections, 0);
	});
});

describe("the port", () => {
	it("stays over a restart, and the page stays let in", async () => {
		const cookie = await page.cookie();
		const { port } = page.gateway;
		await page.gateway.close();
		await page.reopen(port);
		assert.equal(page.gateway.port, port);
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 200);
	});

	it("is another when it is taken, where a cookie of the old one opens nothing", async () => {
		const cookie = await page.cookie();
		const first = page.gateway;
		await page.reopen(first.port);
		try {
			assert.notEqual(page.gateway.port, first.port);
			assert.equal((await page.ask("/", { headers: { cookie } })).status, 401);
			assert.equal(page.connections, 0);
		} finally {
			await first.close();
		}
	});

	it("opens nothing to a cookie of another Pi's gateway that had it", async () => {
		const cookie = await page.cookie();
		const { port } = page.gateway;
		await page.gateway.close();
		await page.reopen(port, { key: randomBytes(32) });
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 401);
	});
});

describe("what is gone while the credentials are awaited", () => {
	/** Resolved when the gateway asks for the credentials, which it gets once `give` is called. */
	let awaited: Promise<unknown>;
	let give: () => void;
	let cookie: string;

	beforeEach(async () => {
		cookie = await page.cookie();
		const asked = Promise.withResolvers<void>();
		const given = Promise.withResolvers<GatewayCredentials>();
		page.credentials = () => {
			asked.resolve();
			return given.promise;
		};
		awaited = asked.promise;
		give = () => given.resolve({ token: TOKEN });
	});

	/** Gives the credentials, then asks for `/probe`: all the Pi got, and over how many connections. */
	async function seenAfterProbe(): Promise<{ readonly urls: string[]; readonly connections: number }> {
		give();
		await page.ask("/probe", { headers: { cookie } });
		return { urls: page.seen.map(({ url }) => url), connections: page.connections };
	}

	const onlyProbe = { urls: ["/probe"], connections: 1 };

	it("a page's request never reaches the Pi", async () => {
		const socket = await page.write(headOf(page, "GET /left", { cookie }));
		await awaited;
		socket.end();
		// The gateway closes its side once it knows: the request is over then.
		await once(socket.resume(), "close");
		assert.deepEqual(await seenAfterProbe(), onlyProbe);
	});

	it("nor does its WebSocket", async () => {
		const upgrade = { connection: "Upgrade", upgrade: "websocket", origin: page.gateway.origin };
		const socket = await page.write(headOf(page, "GET /left", { cookie, ...upgrade }));
		await awaited;
		socket.end();
		// Nothing shows here that the gateway read the end: a whole exchange after it, on another connection, is later.
		await page.ask(page.passPath());
		assert.deepEqual(await seenAfterProbe(), onlyProbe);
	});

	it("nor do those of a gateway that closed", async () => {
		const upgrade = { connection: "Upgrade", upgrade: "websocket", origin: page.gateway.origin };
		await page.write(headOf(page, "GET /left", { cookie }));
		await awaited;
		await page.write(headOf(page, "GET /left", { cookie, ...upgrade }));
		await page.ask(page.passPath());
		const { port } = page.gateway;
		await page.gateway.close();
		await page.reopen(port);
		assert.deepEqual(await seenAfterProbe(), onlyProbe);
	});
});

describe("closing", () => {
	it("keeps no connection to the Pi for a next request", async () => {
		const asked = Promise.withResolvers<Socket>();
		page.answer = (request, response) => {
			asked.resolve(request.socket);
			response.end();
		};
		await page.ask("/", { headers: { cookie: await page.cookie() } });
		const ended = once(await asked.promise, "close");
		await page.gateway.close();
		// By the gateway: the stand-in Pi would keep it for longer than a case lasts.
		await ended;
	});

	it("ends the requests and WebSockets at the Pi", async () => {
		const cookie = await page.cookie();
		const asked = Promise.withResolvers<Socket>();
		const joined = Promise.withResolvers<Socket>();
		page.answer = (request) => asked.resolve(request.socket);
		page.upgrade = (_request, remote) => joined.resolve(remote);
		const upgrade = { connection: "Upgrade", upgrade: "websocket", origin: page.gateway.origin };
		await page.write(headOf(page, "GET /slow", { cookie }));
		await page.write(headOf(page, "GET /chord", { cookie, ...upgrade }));
		const remotes = await Promise.all([asked.promise, joined.promise]);
		const ended = remotes.map((remote) => once(remote.resume(), "end"));
		await page.gateway.close();
		await Promise.all(ended);
	});
});
