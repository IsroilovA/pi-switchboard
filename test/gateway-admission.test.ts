// Whom a gateway lets in (`gateway-admission.ts`): passes, the cookie, and where a request comes from.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { beforeEach, describe, it } from "node:test";
import { GatewayAdmission } from "../gateway-admission.ts";

const PORT = 50_001;
const key = randomBytes(32);
let admission: GatewayAdmission;

beforeEach(() => {
	admission = new GatewayAdmission(PORT, key);
});

/** A request with `headers`, which is all an admission reads of it. */
function requestWith(headers: IncomingHttpHeaders): IncomingMessage {
	return { headers } as IncomingMessage;
}

/** The cookie a pass of `from` is exchanged for, as a browser sends it back. */
function cookieFrom(from: GatewayAdmission): string {
	return from.exchange(from.newPass())!.split(";")[0]!;
}

describe("passes", () => {
	it("are exchanged once for a cookie no script reads and no other site sends", () => {
		const pass = admission.newPass();
		assert.match(admission.exchange(pass)!, /; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200$/);
		assert.equal(admission.exchange(pass), undefined);
	});

	it("are refused when made up, empty or of another gateway", () => {
		assert.equal(admission.exchange("guess"), undefined);
		assert.equal(admission.exchange(""), undefined);
		assert.equal(admission.exchange(new GatewayAdmission(PORT, key).newPass()), undefined);
	});

	it("end after a minute", (test) => {
		const pass = admission.newPass();
		const now = Date.now();
		test.mock.method(Date, "now", () => now + 61_000);
		assert.equal(admission.exchange(pass), undefined);
	});
});

describe("the cookie", () => {
	const holds = (at: GatewayAdmission, cookie: string) => at.holdsCookie(requestWith({ cookie }));

	it("holds among others, and over a restart at the same port", () => {
		const cookie = cookieFrom(admission);
		assert.equal(holds(admission, `a=b; ${cookie}; c=d`), true);
		assert.equal(holds(new GatewayAdmission(PORT, key), cookie), true);
	});

	it("ends after twelve hours", (test) => {
		const cookie = cookieFrom(admission);
		const now = Date.now();
		test.mock.method(Date, "now", () => now + 12 * 60 * 60_000 - 60_000);
		assert.equal(holds(admission, cookie), true);
		test.mock.method(Date, "now", () => now + 12 * 60 * 60_000 + 60_000);
		assert.equal(holds(admission, cookie), false);
	});

	it("opens nothing at another port, nor at another Pi's gateway", () => {
		const cookie = cookieFrom(admission);
		assert.equal(holds(new GatewayAdmission(PORT + 1, key), cookie), false);
		assert.equal(holds(new GatewayAdmission(PORT, randomBytes(32)), cookie), false);
	});

	it("is refused when missing, made up or given a later end", () => {
		const [, signature] = cookieFrom(admission).split(".");
		assert.equal(admission.holdsCookie(requestWith({})), false);
		for (const value of ["", ".", `${Date.now() + 1e9}.forged`, `${Date.now() + 1e9}.${signature}`, "Infinity."]) {
			assert.equal(holds(admission, `pi-switchboard=${value}`), false, value);
		}
	});
});

describe("where a request comes from", () => {
	const own = `127.0.0.1:${PORT}`;

	it("takes the gateway's own page, and an address opened by no site", () => {
		for (const headers of [
			{ host: own },
			{ host: own, origin: `http://${own}`, "sec-fetch-site": "same-origin" },
			{ host: own, "sec-fetch-site": "none" },
		]) {
			assert.equal(admission.isOwn(requestWith(headers)), true, JSON.stringify(headers));
		}
	});

	it("refuses another host name, origin or site", () => {
		for (const headers of [
			{},
			{ host: `evil.example:${PORT}` },
			{ host: `localhost:${PORT}` },
			{ host: "127.0.0.1" },
			{ host: own, origin: "https://evil.example" },
			{ host: own, origin: "null" },
			{ host: own, origin: `http://127.0.0.1:${PORT + 1}` },
			{ host: own, "sec-fetch-site": "cross-site" },
			{ host: own, "sec-fetch-site": "same-site" },
		]) {
			assert.equal(admission.isOwn(requestWith(headers)), false, JSON.stringify(headers));
		}
	});
});
