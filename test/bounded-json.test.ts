// What is read of an untrusted answer: a JSON object of at most 64 KB once decompressed, and nothing past that.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { boundedJson } from "../bounded-json.ts";

describe("reading an untrusted answer", () => {
	it("answers a JSON object, and nothing for what is none", async () => {
		assert.deepEqual(await boundedJson(new Response('{"token":"t"}')), { token: "t" });
		for (const text of ["", "null", '"text"', "<html>", '{"token":']) {
			assert.equal(await boundedJson(new Response(text)), undefined, text);
		}
		assert.equal(await boundedJson(new Response(null)), undefined);
	});

	it("answers nothing for one that breaks off", async () => {
		const broken = new ReadableStream({
			pull: (controller) => controller.error(new Error("gone")),
		});
		assert.equal(await boundedJson(new Response(broken)), undefined);
	});

	it("stops at the limit and cancels the rest of an endless body", async () => {
		let sent = 0;
		const cancelled = Promise.withResolvers<void>();
		const endless = new ReadableStream({
			pull: (controller) => {
				sent += 16 * 1024;
				controller.enqueue(new Uint8Array(16 * 1024));
			},
			cancel: () => cancelled.resolve(),
		});
		assert.equal(await boundedJson(new Response(endless)), undefined);
		await cancelled.promise;
		assert.ok(sent <= 128 * 1024, `${sent} bytes were read`);
	});

	it("counts what a small compressed answer decompresses to", async () => {
		// Well-formed JSON, so that only its size can turn it away.
		const bomb = gzipSync(gzipSync(`{"token":"t","padding":"${"0".repeat(32 * 1024 * 1024)}"}`));
		assert.ok(bomb.byteLength < 1024, `${bomb.byteLength} bytes are sent`);
		const server = createServer((_request, response) =>
			response.writeHead(200, { "content-encoding": "gzip, gzip" }).end(bomb),
		);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
			assert.equal(await boundedJson(answer), undefined);
		} finally {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
