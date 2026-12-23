// What the vault holds of a remote Pi, as written by each version so far: an update must go on reading all of them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { secretOf, vaultBytesOf } from "../credential.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

/** Version 1, as it was written. Never change it: add the next version's beside it. */
const VERSION_1 =
	'{"version":1,"secret":{"token":"id.secret","grant":{"accessToken":"a","refreshToken":"r","renewAt":1,"expiresAt":2,"clientId":"c","tokenEndpoint":"https://t.cloudflareaccess.com/token","resource":"https://pi.example.com"},"key":"AAAA"}}';

describe("the vault's secret", () => {
	it("is read as version 1 wrote it", () => {
		const secret = secretOf(bytes(VERSION_1));
		assert.equal(secret?.token, "id.secret");
		assert.equal(secret?.grant?.refreshToken, "r");
		assert.equal(new TextDecoder().decode(vaultBytesOf(secret!)), VERSION_1);
	});

	it("is none when it is no secret, or a later version's", () => {
		for (const text of [
			"",
			"null",
			"{}",
			'{"version":2,"secret":{}}',
			VERSION_1.replace('"version":1', '"version":2'),
		]) {
			assert.equal(secretOf(bytes(text)), undefined, text);
		}
	});
});
