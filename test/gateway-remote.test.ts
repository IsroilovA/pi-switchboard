// The gateway's connections to its remote Pi (`gateway-remote.ts`): where the credentials go, and whose refusal is told.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { GatewayPage, TOKEN } from "./support/gateway-page.ts";
import { StandInServer } from "./support/stand-in-server.ts";

let page: GatewayPage;
let cookie: string;

beforeEach(async () => {
	page = await GatewayPage.open();
	cookie = await page.cookie();
});

afterEach(() => page.close());

describe("a redirect", () => {
	it("elsewhere is the page's to follow, without any credential", async () => {
		const elsewhere = await StandInServer.start();
		try {
			const location = `${elsewhere.origin}/landing`;
			page.answer = (_request, response) => response.writeHead(302, { location }).end();
			const headers = { cookie, authorization: `Bearer ${await page.signIn(cookie)}` };
			const answer = await page.ask("/x", { headers });
			assert.equal(answer.status, 302);
			assert.equal(answer.headers.location, location);
			const seen = JSON.stringify(answer);
			for (const secret of [TOKEN, "access-1"])
				assert.equal(seen.includes(secret), false, "no credential on the way");
			assert.deepEqual(elsewhere.asked, []);
		} finally {
			await elsewhere.stop();
		}
	});

	it("to Cloudflare's sign-in never reaches the page", async () => {
		page.answer = (_request, response) =>
			response.writeHead(302, { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login" }).end();
		const answer = await page.ask("/x", { headers: { cookie } });
		assert.equal(answer.status, 503);
		assert.equal(answer.headers.location, undefined);
	});
});

describe("Cloudflare Access's refusal", () => {
	const challenge = { "www-authenticate": 'Bearer realm="OAuth", resource_metadata="https://x/"' };

	it("names the access token turned away, not one renewed since", async () => {
		page.answer = (_request, response) => {
			page.credentials = async () => ({ token: TOKEN, accessToken: "access-2" });
			response.writeHead(401, challenge).end();
		};
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 503);
		assert.deepEqual(page.refused, ["access-1"]);
	});

	it("names none when none was sent", async () => {
		page.credentials = async () => ({ token: TOKEN });
		page.answer = (_request, response) => response.writeHead(401, challenge).end();
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 503);
		assert.deepEqual(page.refused, []);
	});

	it("is not the Pi's own 401, which passes", async () => {
		page.answer = (_request, response) => response.writeHead(401).end();
		assert.equal((await page.ask("/", { headers: { cookie } })).status, 401);
		assert.deepEqual(page.refused, []);
	});
});
