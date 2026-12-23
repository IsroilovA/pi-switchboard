// What signs this Pi in to a remote one, server only: the sign-in the remote Pi issued, and Cloudflare Access's grant
// where it stands in front. Kept in Pi's vault (`store.ts`), never in state, a log or an error.

import { randomBytes } from "node:crypto";
import { checkValue, int, lit, nul, obj, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { RemotePiId } from "./contract.ts";

/**
 * Cloudflare Access's approval of a person for one address: its tokens, from when on it is renewed and when the access
 * token ends (ms since 1970), and what renewing it takes. A refresh token may work once: a renewed grant replaces this one
 * everywhere at once.
 */
export const AccessGrant = obj({
	accessToken: str(),
	refreshToken: union([str(), nul()]),
	renewAt: int(),
	expiresAt: int(),
	clientId: str(),
	tokenEndpoint: str(),
	resource: str(),
});

/** Cloudflare Access's approval (see `AccessGrant`). */
export type AccessGrant = Static<typeof AccessGrant>;

/** What the vault keeps of a remote Pi: `token`, its sign-in; `key`, 32 random bytes (base64url) its gateway signs with. */
export const RemotePiSecret = obj({ token: str(), grant: union([AccessGrant, nul()]), key: str() });

/** What the vault keeps of a remote Pi (see `RemotePiSecret`). */
export type RemotePiSecret = Static<typeof RemotePiSecret>;

/** A new key for a gateway (`RemotePiSecret`'s `key`). */
export function newGatewayKey(): string {
	return randomBytes(32).toString("base64url");
}

/**
 * The version of `RemotePiSecret` in the vault. The vault keeps bytes and migrates nothing: a change of the shape raises
 * this, and `secretOf` then reads the versions before too. Else the update would sign every remote Pi out.
 */
const SECRET_VERSION = 1;

/** A secret as the vault holds it. */
const VaultSecret = obj({ version: lit(SECRET_VERSION), secret: RemotePiSecret });

/** The bytes the vault keeps for `secret`. */
export function vaultBytesOf(secret: RemotePiSecret): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(JSON.stringify({ version: SECRET_VERSION, secret }));
}

/** The secret in the vault's `bytes`; `undefined` when they hold none of a version known here. */
export function secretOf(bytes: Uint8Array): RemotePiSecret | undefined {
	try {
		const kept: unknown = JSON.parse(new TextDecoder().decode(bytes));
		// Checked right here.
		return checkValue(VaultSecret, kept) === undefined ? (kept as Static<typeof VaultSecret>).secret : undefined;
	} catch {
		return undefined;
	}
}

/** What a request to a remote Pi carries: its sign-in, and Cloudflare Access's token where one is needed. */
export type RequestCredentials = { readonly token?: string | undefined; readonly accessToken?: string | undefined };

/**
 * What a finished sign-in hands over (`CredentialFlow.run`'s answer): `signedIn`, a sign-in the Pi at `origin` issued,
 * for the listed `pi` or a new one (`null`), with the grant it came through; `approved`, a new grant alone, for a listed
 * Pi whose sign-in still stands.
 */
export const RemotePiCredential = union([
	obj({
		kind: lit("signedIn"),
		pi: union([RemotePiId, nul()]),
		origin: str(),
		token: str(),
		grant: union([AccessGrant, nul()]),
	}),
	obj({ kind: lit("approved"), pi: RemotePiId, grant: AccessGrant }),
]);

/** What a finished sign-in hands over (see `RemotePiCredential`). */
export type RemotePiCredential = Static<typeof RemotePiCredential>;
