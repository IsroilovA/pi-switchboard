// Cloudflare's approval: the browser's return and who may bring it, renewing, and which servers are trusted with it.
// Against stand-ins on this computer; the cases about other hosts stand in for `fetch`, so none is ever reached.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { AccessError, type Approval, approve, isAccessOrigin, renew } from "../access.ts";
import type { AccessGrant } from "../credential.ts";
import { approveInBrowser, StandInPi } from "./support/stand-in-pi.ts";
import { StandInServer } from "./support/stand-in-server.ts";

const METADATA = "/.well-known/oauth-authorization-server";

/** Whether an error is an `AccessError` for `reason`. */
const because = (reason: AccessError["reason"]) => (error: unknown) =>
	error instanceof AccessError && error.reason === reason;

/** The address `approval` has Cloudflare send the browser back to, with `query` in it. */
function returnAddress(approval: Approval, query: Readonly<Record<string, string>>): URL {
	const sent = new URL(approval.url).searchParams;
	const back = new URL(sent.get("redirect_uri")!);
	back.search = new URLSearchParams({ state: sent.get("state")!, ...query }).toString();
	return back;
}

/** An authorization server's details, all at `origin`, but for what `other` says. */
function detailsAt(origin: string, other: Readonly<Record<string, unknown>> = {}) {
	return {
		issuer: origin,
		authorization_endpoint: `${origin}/authorize`,
		token_endpoint: `${origin}/token`,
		registration_endpoint: `${origin}/register`,
		...other,
	};
}

describe("an approval", () => {
	let pi: StandInPi;
	beforeEach(async () => {
		pi = await StandInPi.start();
		pi.front = "managedOAuth";
	});
	afterEach(() => pi.down());

	it("gives a grant for this Pi once the browser came back, proving who asked for it", async () => {
		const approval = await approve(pi.origin);
		await approveInBrowser(approval.url);
		const grant = await approval.grant;
		assert.ok(pi.accessTokens.has(grant.accessToken));
		assert.equal(grant.resource, pi.origin);
		assert.ok(grant.expiresAt > Date.now() && grant.expiresAt <= Date.now() + 900_000);
		const exchange = new URLSearchParams(pi.asked.find(({ path }) => path === "/oauth/token")!.body);
		assert.equal(exchange.get("code"), "code");
		assert.equal(exchange.get("resource"), pi.origin);
		const challenge = createHash("sha256").update(exchange.get("code_verifier")!).digest("base64url");
		assert.equal(new URL(approval.url).searchParams.get("code_challenge"), challenge);
	});

	it("takes a return for its own state alone", async () => {
		const approval = await approve(pi.origin);
		const stolen = await fetch(returnAddress(approval, { state: "another", code: "stolen" }));
		assert.equal(stolen.status, 404);
		await approveInBrowser(approval.url);
		await approval.grant;
		const exchange = pi.asked.find(({ path }) => path === "/oauth/token")!;
		assert.equal(new URLSearchParams(exchange.body).get("code"), "code");
	});

	it("survives any address asked of it, and still takes the return", async () => {
		const { url, grant } = await approve(pi.origin);
		const back = new URL(new URL(url).searchParams.get("redirect_uri")!);
		for (const target of ["//", "//[", "http://", "/\\", "*"])
			assert.equal(await statusOf(back, target), 404, target);
		await approveInBrowser(url);
		assert.ok((await grant).accessToken);
	});

	it("takes a return that names its server, and none that names another", async () => {
		const own = await approve(pi.origin);
		await fetch(returnAddress(own, { code: "code", iss: pi.origin }));
		await own.grant;
		const mixed = await approve(pi.origin);
		const page = await fetch(returnAddress(mixed, { code: "code", iss: "https://evil.example" }));
		assert.match(await page.text(), /didn’t finish/);
		await assert.rejects(mixed.grant, because("failed"));
		assert.equal(pi.asked.filter(({ path }) => path === "/oauth/token").length, 1);
	});

	it("says a refusal and a return without a code apart", async () => {
		const refused = await approve(pi.origin);
		await fetch(returnAddress(refused, { error: "access_denied" }));
		await assert.rejects(refused.grant, because("refused"));
		const broken = await approve(pi.origin);
		await fetch(returnAddress(broken, { error: "server_error" }));
		await assert.rejects(broken.grant, because("failed"));
	});

	it("stops listening when given up, and once the browser came back", async () => {
		const left = await approve(pi.origin);
		left.close();
		await assert.rejects(left.grant, because("expired"));
		await assert.rejects(fetch(returnAddress(left, { code: "code" })));
		const done = await approve(pi.origin);
		await approveInBrowser(done.url);
		await done.grant;
		await assert.rejects(fetch(returnAddress(done, { code: "again" })));
	});
});

describe("renewing a grant", () => {
	let pi: StandInPi;
	let grant: AccessGrant;
	beforeEach(async () => {
		pi = await StandInPi.start();
		pi.front = "managedOAuth";
		const approval = await approve(pi.origin);
		await approveInBrowser(approval.url);
		grant = await approval.grant;
	});
	afterEach(() => pi.down());

	it("gives new tokens, each refresh token used once", async () => {
		const renewed = await renew(grant);
		assert.ok(pi.accessTokens.has(renewed.accessToken));
		assert.notEqual(renewed.refreshToken, grant.refreshToken);
		assert.equal(renewed.tokenEndpoint, grant.tokenEndpoint);
		await assert.rejects(renew(grant), because("refused"));
		await assert.rejects(renew({ ...grant, refreshToken: null }), because("refused"));
	});

	it("tells an approval that ended from a server in trouble or out of reach", async () => {
		pi.broken = 503;
		await assert.rejects(renew(grant), because("failed"));
		pi.broken = 429;
		await assert.rejects(renew(grant), because("failed"));
		pi.broken = 400;
		await assert.rejects(renew(grant), because("refused"));
		await pi.down();
		await assert.rejects(renew(grant), because("failed"));
	});
});

describe("a server's answers", () => {
	let server: StandInServer;
	beforeEach(async () => {
		server = await StandInServer.start();
		server.answers.set(METADATA, { value: detailsAt(server.origin) });
		server.answers.set("/register", { status: 201, value: { client_id: "client" } });
	});
	afterEach(() => server.stop());

	/** What came of an approval whose tokens are answered with `value`. */
	async function approvedWith(value: unknown): Promise<AccessGrant> {
		server.answers.set("/token", { value });
		const approval = await approve(server.origin);
		await approveInBrowser(approval.url);
		return approval.grant;
	}

	it("offer no approval without Managed OAuth or its registration, and fail one while in trouble", async () => {
		server.answers.set("/register", { status: 403 });
		await assert.rejects(approve(server.origin), because("notOffered"));
		server.answers.set("/register", { status: 502 });
		await assert.rejects(approve(server.origin), because("failed"));
		server.answers.set(METADATA, { value: detailsAt(server.origin, { registration_endpoint: undefined }) });
		await assert.rejects(approve(server.origin), because("notOffered"));
		server.answers.set(METADATA, { status: 502 });
		await assert.rejects(approve(server.origin), because("failed"));
		server.answers.delete(METADATA);
		await assert.rejects(approve(server.origin), because("notOffered"));
	});

	it("are read no further than their limit", async () => {
		const padding = "0".repeat(100_000);
		await assert.rejects(approvedWith({ access_token: "a", padding }), because("failed"));
		server.answers.set(METADATA, { value: detailsAt(server.origin, { padding }) });
		await assert.rejects(approve(server.origin), because("notOffered"));
	});

	it("give no grant with a token no header can carry", async () => {
		await assert.rejects(approvedWith({ access_token: "a\r\nx-evil: 1" }), because("failed"));
	});

	it("give a grant that ends at a whole time, whatever they say of it", async () => {
		for (const expires_in of [undefined, "900", 0, -1, 1e300, 899.5]) {
			const { expiresAt } = await approvedWith({ access_token: "a", expires_in });
			assert.ok(Number.isSafeInteger(expiresAt), String(expires_in));
			assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 900_000, String(expires_in));
		}
	});
});

describe("whom an approval is trusted with", () => {
	const PI = "https://pi.example.com";
	const TEAM = "https://team.cloudflareaccess.com";
	const EVIL = "https://evil.example";
	const realFetch = globalThis.fetch;
	/** The addresses asked, this computer's own left out. */
	let asked: string[];

	/** Has the Pi at `PI` name `details`; every other host answers a registration or tokens. */
	function pretend(details: unknown): void {
		asked = [];
		mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
			const url = new URL(input);
			if (url.hostname === "127.0.0.1") return realFetch(input, init);
			asked.push(url.href);
			if (url.pathname === METADATA) return Response.json(details);
			if (url.pathname === "/register") return Response.json({ client_id: "client" }, { status: 201 });
			return Response.json({ access_token: "access" });
		});
	}
	afterEach(() => mock.restoreAll());

	it("is a Cloudflare Access team, or the Pi's own address", async () => {
		for (const at of [TEAM, PI]) {
			pretend(detailsAt(at));
			const approval = await approve(PI);
			assert.equal(new URL(approval.url).origin, at);
			await approveInBrowser(approval.url);
			assert.equal((await approval.grant).accessToken, "access");
			assert.deepEqual(asked, [PI + METADATA, `${at}/register`, `${at}/token`]);
		}
	});

	it("is never two servers: a real team's page and a code sent elsewhere", async () => {
		const mixed = [
			detailsAt(TEAM, { token_endpoint: `${PI}/token` }),
			detailsAt(TEAM, { registration_endpoint: `${PI}/register` }),
			detailsAt(PI, { authorization_endpoint: `${TEAM}/authorize` }),
			detailsAt(TEAM, { token_endpoint: "https://other.cloudflareaccess.com/token" }),
			detailsAt(TEAM, { issuer: "https://other.cloudflareaccess.com" }),
		];
		for (const details of mixed) {
			pretend(details);
			await assert.rejects(approve(PI), because("failed"));
			assert.deepEqual(asked, [PI + METADATA]);
		}
	});

	it("is no other host, nor one over plain HTTP", async () => {
		for (const at of [EVIL, "http://pi.example.com", "http://team.cloudflareaccess.com"]) {
			pretend(detailsAt(at));
			await assert.rejects(approve(PI), because("failed"));
			assert.deepEqual(asked, [PI + METADATA]);
		}
	});

	it("knows Cloudflare Access's own origins", () => {
		assert.ok(isAccessOrigin(TEAM));
		for (const origin of [
			"http://team.cloudflareaccess.com",
			"https://team.cloudflareaccess.com.evil.example",
			"https://cloudflareaccess.com",
			"https://evilcloudflareaccess.com",
			"https://evil.example/.cloudflareaccess.com",
		]) {
			assert.ok(!isAccessOrigin(origin), origin);
		}
	});
});

/** The status the listener at `at` answers to `target`, sent as it is: `fetch` would tidy it up. */
function statusOf(at: URL, target: string): Promise<number | undefined> {
	return new Promise((resolve, reject) => {
		request({ host: at.hostname, port: at.port, path: target }, (answer) => {
			answer.resume();
			resolve(answer.statusCode);
		})
			.on("error", reject)
			.end();
	});
}
