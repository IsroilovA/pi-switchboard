// The requests Switchboard makes itself: how a Pi stands, redeeming a link, ending a sign-in, and what is Cloudflare's
// answer rather than the Pi's.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { type PiLink, readLink } from "../links.ts";
import { ACCESS_HEADER, accessAsks, redeem, signOut, standing } from "../remote-pi.ts";
import { StandInPi } from "./support/stand-in-pi.ts";
import { StandInServer } from "./support/stand-in-server.ts";

let pi: StandInPi;
beforeEach(async () => {
	pi = await StandInPi.start();
});
afterEach(() => pi.down());

/** The link `text` holds. */
function linkIn(text: string): PiLink {
	const read = readLink(text);
	assert.ok(read.kind === "link");
	return read.link;
}

/** A sign-in the Pi issued. */
async function signedIn(): Promise<string> {
	const answer = await redeem(linkIn(pi.signInLink()), {});
	assert.ok(answer.kind === "signedIn");
	return answer.token;
}

describe("how a Pi stands", () => {
	it("tells whether it takes the sign-in", async () => {
		const token = await signedIn();
		assert.equal(await standing(pi.origin, { token }, undefined), "signedIn");
		assert.equal(await standing(pi.origin, { token: "ended" }, undefined), "signedOut");
	});

	it("tells what Cloudflare in front of it wants, and passes with its token", async () => {
		const token = await signedIn();
		pi.front = "browserOnly";
		assert.equal(await standing(pi.origin, { token }, undefined), "browserOnly");
		pi.front = "managedOAuth";
		assert.equal(await standing(pi.origin, { token }, undefined), "access");
		pi.accessTokens.add("access");
		assert.equal(await standing(pi.origin, { token, accessToken: "access" }, undefined), "signedIn");
	});

	it("is offline in trouble, out of reach, and when the asking is given up", async () => {
		pi.broken = 502;
		assert.equal(await standing(pi.origin, {}, undefined), "offline");
		assert.equal(await standing(pi.origin, {}, AbortSignal.abort()), "offline");
		await pi.down();
		assert.equal(await standing(pi.origin, {}, undefined), "offline");
	});
});

describe("redeeming a link", () => {
	it("gives a sign-in the Pi takes, once", async () => {
		const link = linkIn(pi.signInLink());
		const answer = await redeem(link, {});
		assert.ok(answer.kind === "signedIn" && pi.signIns.has(answer.token));
		assert.deepEqual(await redeem(link, {}), { kind: "refused" });
	});

	it("asks a newcomer's name first", async () => {
		const link = linkIn(pi.inviteLink("Ann"));
		assert.deepEqual(await redeem(link, {}), { kind: "name", note: "Ann" });
		assert.equal((await redeem(link, { name: "Bea" })).kind, "signedIn");
	});

	it("sends the secret to the Pi's address alone, through Cloudflare with its token", async () => {
		const link = linkIn(pi.signInLink());
		pi.front = "browserOnly";
		assert.deepEqual(await redeem(link, {}), { kind: "browserOnly" });
		pi.front = "managedOAuth";
		assert.deepEqual(await redeem(link, {}), { kind: "access" });
		pi.accessTokens.add("access");
		assert.equal((await redeem(link, { accessToken: "access" })).kind, "signedIn");
		assert.equal(pi.asked.at(-1)!.headers[ACCESS_HEADER], "access");
	});

	it("says a refusal only for the Pi's own, a 403", async () => {
		const link = linkIn(pi.signInLink());
		for (const status of [400, 404, 429, 500, 502, 503]) {
			pi.broken = status;
			assert.deepEqual(await redeem(link, {}), { kind: "unreachable" }, String(status));
		}
		pi.broken = 403;
		assert.deepEqual(await redeem(link, {}), { kind: "refused" });
		await pi.down();
		assert.deepEqual(await redeem(link, {}), { kind: "unreachable" });
	});
});

describe("a stranger's answer to a link", () => {
	let server: StandInServer;
	beforeEach(async () => {
		server = await StandInServer.start();
	});
	afterEach(() => server.stop());

	const PATH = "/_pi-roam/invite/";
	const answered = (value: unknown) => {
		server.answers.set(PATH, { value });
		return redeem({ origin: server.origin, path: PATH, secret: "secret" }, {});
	};

	it("is no sign-in when it isn't what a Pi says", async () => {
		for (const value of [null, "text", {}, { token: 1 }, { token: "" }, { token: "a\r\nx-evil: 1" }, { ask: true }]) {
			assert.deepEqual(await answered(value), { kind: "unreachable" }, JSON.stringify(value));
		}
	});

	it("is read no further than its limit", async () => {
		assert.deepEqual(await answered({ token: "t", padding: "0".repeat(100_000) }), { kind: "unreachable" });
	});

	it("shows no more of a note than a name could hold", async () => {
		assert.deepEqual(await answered({ ask: { note: "a".repeat(1000) } }), { kind: "name", note: "a".repeat(200) });
		assert.deepEqual(await answered({ ask: { note: 1 } }), { kind: "name", note: "" });
	});

	it("takes the secret nowhere else by a redirect", async () => {
		server.answers.set(PATH, { status: 307, headers: { location: `${pi.origin}${PATH}` } });
		const answer = await redeem({ origin: server.origin, path: PATH, secret: "secret" }, {});
		assert.deepEqual(answer, { kind: "unreachable" });
		assert.deepEqual(pi.asked, []);
	});
});

describe("ending a sign-in", () => {
	it("ends it on the Pi, and says when the Pi couldn't be told", async () => {
		const token = await signedIn();
		assert.equal(await signOut(pi.origin, { token }, undefined), true);
		assert.ok(!pi.signIns.has(token));
		assert.equal(await signOut(pi.origin, { token }, undefined), false);
		await pi.down();
		assert.equal(await signOut(pi.origin, { token }, undefined), false);
	});
});

describe("whose answer it is", () => {
	const asks = (status: number, headers: Record<string, string>) => accessAsks(status, new Headers(headers));

	it("is Cloudflare's with its challenge or its login page", () => {
		const metadata = 'resource_metadata="https://pi.example.com/.well-known/x"';
		assert.equal(asks(401, { "www-authenticate": `Bearer realm="OAuth", ${metadata}` }), "access");
		assert.equal(asks(302, { "www-authenticate": `Cloudflare-Access ${metadata}` }), "browserOnly");
		const login = "https://team.cloudflareaccess.com/cdn-cgi/access/login/pi.example.com";
		assert.equal(asks(302, { location: login }), "browserOnly");
	});

	it("is the Pi's with anything else", () => {
		assert.equal(asks(200, {}), undefined);
		assert.equal(asks(401, {}), undefined);
		assert.equal(asks(401, { "www-authenticate": 'Bearer realm="pi"' }), undefined);
		assert.equal(asks(302, { location: "/elsewhere" }), undefined);
		assert.equal(asks(302, { location: "https://cloudflareaccess.com.evil.example/" }), undefined);
	});
});
