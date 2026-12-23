// What a pasted link is read as, and what is refused.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type PiLink, readLink } from "../links.ts";

/** The link `text` is read as. */
function linkIn(text: string): PiLink {
	const read = readLink(text);
	assert.ok(read.kind === "link", `${text}: ${read.kind}`);
	return read.link;
}

describe("a pasted link", () => {
	it("reads a device link, with or without https://", () => {
		const device = { origin: "https://pi.example.com", path: "/_pi-roam/sign-in/link/", secret: "ann.s3" };
		assert.deepEqual(linkIn("  https://pi.example.com/_pi-roam/sign-in/link/#ann.s3\n"), device);
		assert.deepEqual(linkIn("pi.example.com/_pi-roam/sign-in/link/#ann.s3"), device);
	});

	it("reads an owner link, at a port and under the older prefix", () => {
		assert.deepEqual(linkIn("https://pi.example.com:8443/_p4/sign-in/owner/#tok"), {
			origin: "https://pi.example.com:8443",
			path: "/_p4/sign-in/owner/",
			secret: "tok",
		});
	});

	it("reads an invite link, its secret after the # or in the path", () => {
		const invite = { origin: "https://pi.example.com", path: "/_pi-roam/invite/", secret: "tok" };
		assert.deepEqual(linkIn("https://pi.example.com/_pi-roam/invite/#tok"), invite);
		assert.deepEqual(linkIn("https://pi.example.com/_pi-roam/invite/tok"), invite);
	});

	it("says when the secret is missing", () => {
		for (const text of [
			"https://pi.example.com",
			"pi.example.com",
			"https://pi.example.com/_pi-roam/sign-in/link/",
			"https://pi.example.com/_pi-roam/invite/",
		]) {
			assert.equal(readLink(text).kind, "noSecret", text);
		}
	});

	it("refuses what is no link of a Pi's", () => {
		for (const text of [
			"",
			"hello",
			"hello there",
			"javascript://x/_pi-roam/sign-in/link/#t",
			"https://user:pw@pi.example.com/_pi-roam/sign-in/link/#t",
			"https://pi.example.com/_pi-roam/sign-in/radius/#t",
			"https://pi.example.com/x/_pi-roam/invite/#t",
		]) {
			assert.equal(readLink(text).kind, "notLink", text);
		}
	});

	it("takes plain HTTP on this computer alone", () => {
		assert.equal(linkIn("http://127.0.0.1:9/_pi-roam/sign-in/owner/#t").origin, "http://127.0.0.1:9");
		assert.equal(linkIn("http://localhost:9/_pi-roam/sign-in/owner/#t").origin, "http://localhost:9");
		for (const host of ["pi.example.com", "127.0.0.1.evil.example"]) {
			assert.equal(readLink(`http://${host}/_pi-roam/sign-in/owner/#t`).kind, "notHttps", host);
		}
	});
});
