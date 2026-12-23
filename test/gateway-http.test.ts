// The gateway's HTTP side (`gateway-http.ts`) in front of a remote Pi that may answer anything: what passes, where a
// body ends, and that no answer ends the Pi this runs in.

import assert from "node:assert/strict";
import { once } from "node:events";
import type { Socket } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import { GatewayPage, headOf, textOf } from "./support/gateway-page.ts";

let page: GatewayPage;
let cookie: string;

beforeEach(async () => {
	page = await GatewayPage.open();
	cookie = await page.cookie();
});

afterEach(() => page.close());

describe("answers", () => {
	it("pass large bodies whole, both ways", async () => {
		const large = "x".repeat(5_000_000);
		page.answer = (_request, response) => response.end(large);
		const answer = await page.ask("/upload", { method: "POST", headers: { cookie }, body: large });
		assert.equal(page.seen[0]!.body.length, large.length);
		assert.equal(answer.body.length, large.length);
	});

	it("are seen to have started before their first bytes", async () => {
		page.answer = (_request, response) =>
			response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
		const socket = await page.write(headOf(page, "GET /events", { cookie }));
		const [head] = await once(socket, "data");
		assert.match(String(head), /^HTTP\/1\.1 200 /);
	});

	it("that break off break off at the page too", async () => {
		page.answer = (request, response) => {
			response.writeHead(200, { "content-length": "100" }).write("half", () => request.socket.destroy());
		};
		await assert.rejects(page.ask("/", { headers: { cookie } }), { code: "ECONNRESET" });
	});

	it("that come before the whole body leave the page's connection usable", async () => {
		// Answers at the head and never reads the body.
		page.remote.removeAllListeners("request");
		page.remote.on("request", (request) => request.socket.write("HTTP/1.1 413 No\r\nContent-Length: 0\r\n\r\n"));
		const body = "x".repeat(3_000_000);
		const socket = await page.write(
			headOf(page, "POST /a", { cookie, "content-length": String(body.length) }) +
				body +
				headOf(page, "GET /b", { cookie, connection: "close" }),
		);
		assert.equal((await textOf(socket)).match(/HTTP\/1\.1 413 /g)?.length, 2);
	});

	it("are a 502 while the Pi can't be reached", async () => {
		await page.stopRemote();
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 502);
	});

	for (const status of ["000", "099", "199", "600", "999"]) {
		it(`with the status ${status} are a 502, and the gateway goes on`, async () => {
			page.answer = (request) => request.socket.end(`HTTP/1.1 ${status} Odd\r\nContent-Length: 0\r\n\r\n`);
			// 199 is an interim answer: none follows it here.
			assert.equal((await page.ask("/", { headers: { cookie } })).status, 502);
			page.answer = (_request, response) => response.end("ok");
			assert.equal((await page.ask("/", { headers: { cookie } })).status, 200);
		});
	}

	it("that switch protocols unasked are a 502 at once", async () => {
		for (const lines of ["Connection: Upgrade\r\nUpgrade: websocket\r\n", ""]) {
			page.answer = (request) => request.socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines}\r\n`);
			assert.equal((await page.ask("/", { headers: { cookie } })).status, 502);
		}
	});
});

describe("where a body ends", () => {
	/** A body that is a request itself: read as one if the gateway leaves out where the body ends. */
	const BODY = "GET /smuggled HTTP/1.1\r\nHost: x\r\n\r\n";

	// Not HEAD: Node asks nothing more on a connection that carried one.
	for (const method of ["GET", "DELETE", "OPTIONS", "POST", "PUT", "PATCH"]) {
		it(`is kept for a ${method}, chunked or counted`, async () => {
			for (const framing of [{ "transfer-encoding": "chunked" }, { "content-length": String(BODY.length) }]) {
				page.seen.length = 0;
				await page.ask("/carrier", { method, headers: { cookie, ...framing }, body: BODY });
				// Asked on the same connection to the Pi: whatever came between is seen first.
				await page.ask("/after", { headers: { cookie } });
				const seen = page.seen.map((each) => [each.method, each.url, each.body]);
				assert.deepEqual(seen, [
					[method, "/carrier", BODY],
					["GET", "/after", ""],
				]);
			}
			assert.equal(page.connections, 1, "one connection for them all");
		});
	}

	it("is kept when the page calls its length one connection's", async () => {
		const headers = { cookie, connection: "close, content-length", "content-length": String(BODY.length) };
		await page.ask("/carrier", { headers, body: BODY });
		await page.ask("/after", { headers: { cookie } });
		assert.deepEqual(
			page.seen.map(({ url }) => url),
			["/carrier", "/after"],
		);
	});
});

describe("a page that leaves", () => {
	it("ends its request to the Pi", async () => {
		const asked = Promise.withResolvers<Socket>();
		page.answer = (request) => asked.resolve(request.socket);
		const socket = await page.write(headOf(page, "GET /slow", { cookie }));
		const remote = await asked.promise;
		const ended = once(remote, "close");
		socket.destroy();
		await ended;
	});
});
