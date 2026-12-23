// One remote Pi over HTTPS: the few requests Switchboard makes itself (redeeming a link, asking whether a sign-in still
// stands, ending one). What answers is untrusted, and no redirect is followed: the credentials go to this origin only.

import { SIGN_OUT_PATH } from "@earendil-works/pi-roam/v1";
import { isAccessOrigin } from "./access.ts";
import { boundedJson } from "./bounded-json.ts";
import type { RequestCredentials } from "./credential.ts";
import type { PiLink } from "./links.ts";

/** The header Cloudflare's token travels in: `Authorization` stays free for the Pi's own sign-in. */
export const ACCESS_HEADER = "cf-access-token";

/**
 * How a Pi stands for some credentials: `signedIn`; `signedOut`, it doesn't take the sign-in; `access`, Cloudflare Access
 * in front of it wants an approval; `browserOnly`, Cloudflare Access lets no app in; `offline`, no Pi answered.
 */
export type Standing = "signedIn" | "signedOut" | "access" | "browserOnly" | "offline";

/**
 * What redeeming a link came to: `signedIn`, with the sign-in; `name`, an invite asks what to call the newcomer, offering
 * `note`; `refused`, the Pi doesn't take the link; `access` and `browserOnly`, as in `Standing`; `unreachable`, no Pi
 * answered.
 */
export type Redeemed =
	| { readonly kind: "signedIn"; readonly token: string }
	| { readonly kind: "name"; readonly note: string }
	| { readonly kind: "refused" | "access" | "browserOnly" | "unreachable" };

/** Where a Pi says whether a sign-in stands. */
const SIGNED_IN_PATH = "/_pi-roam/signed-in";

/** How the Pi at `origin` stands for `credentials`. */
export async function standing(
	origin: string,
	credentials: RequestCredentials,
	signal: AbortSignal | undefined,
): Promise<Standing> {
	const answer = await ask(origin, SIGNED_IN_PATH, credentials, {}, signal);
	if (answer === undefined) return "offline";
	await discard(answer);
	const access = accessAsks(answer.status, answer.headers);
	if (access !== undefined) return access;
	if (answer.status === 200) return "signedIn";
	return answer.status === 401 ? "signedOut" : "offline";
}

/**
 * Redeems `link`, through Cloudflare Access with `accessToken`; `name` is what a newcomer wants to be called. It takes no
 * signal: a request cut off may have used the link up, and whoever gave up still has to end the sign-in it made.
 */
export async function redeem(
	{ origin, path, secret }: PiLink,
	{ name, accessToken }: { readonly name?: string | undefined; readonly accessToken?: string | undefined },
): Promise<Redeemed> {
	const post = {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ token: secret, name }),
	};
	const answer = await ask(origin, path, { accessToken }, post, undefined);
	if (answer === undefined) return { kind: "unreachable" };
	const access = accessAsks(answer.status, answer.headers);
	if (access !== undefined || answer.status !== 200) {
		await discard(answer);
		// A Pi refuses a link with 403; any other status is a proxy's or a server's in trouble.
		return { kind: access ?? (answer.status === 403 ? "refused" : "unreachable") };
	}
	return redeemedOf(await boundedJson(answer));
}

/** Ends the sign-in on the remote Pi; `false` when it could not be told or refused. */
export async function signOut(
	origin: string,
	credentials: RequestCredentials,
	signal: AbortSignal | undefined,
): Promise<boolean> {
	const answer = await ask(origin, SIGN_OUT_PATH, credentials, { method: "POST" }, signal);
	if (answer === undefined) return false;
	await discard(answer);
	return answer.ok;
}

/**
 * What Cloudflare Access asks for with an answer of its own: `access`, an approval an app can get (Managed OAuth);
 * `browserOnly`, a sign-in only a browser can do. `undefined`: the answer is the Pi's.
 */
export function accessAsks(status: number, headers: Headers): "access" | "browserOnly" | undefined {
	const challenge = headers.get("www-authenticate") ?? "";
	if (status === 401 && /^Bearer\b.*\bresource_metadata=/i.test(challenge)) return "access";
	const location = headers.get("location") ?? "";
	const toLogin = URL.canParse(location) && isAccessOrigin(new URL(location).origin);
	return toLogin || /^Cloudflare-Access\b/i.test(challenge) ? "browserOnly" : undefined;
}

/** The longest name a Pi takes from a newcomer. */
export const NEWCOMER_NAME_MAX = 200;

/** What a Pi's answer to a link says: a sign-in it can be sent back as a header, a question, or nothing a Pi says. */
function redeemedOf(value: Readonly<Record<string, unknown>> | undefined): Redeemed {
	const { token, ask: asked } = value ?? {};
	if (typeof token === "string" && /^[\x21-\x7e]{1,1000}$/.test(token)) return { kind: "signedIn", token };
	if (typeof asked !== "object" || asked === null) return { kind: "unreachable" };
	const note = "note" in asked && typeof asked.note === "string" ? asked.note : "";
	return { kind: "name", note: note.slice(0, NEWCOMER_NAME_MAX) };
}

/** Lets go of an answer's body unread; one that broke off meanwhile changes nothing. */
async function discard({ body }: Response): Promise<void> {
	await body?.cancel().catch(() => {});
}

const TIMEOUT_MS = 15_000;

/** The answer of the Pi at `origin` to one request; `undefined` when none came. */
async function ask(
	origin: string,
	path: string,
	{ token, accessToken }: RequestCredentials,
	init: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string },
	signal: AbortSignal | undefined,
): Promise<Response | undefined> {
	const headers = {
		"user-agent": "Pi Switchboard",
		...init.headers,
		...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
		...(accessToken === undefined ? {} : { [ACCESS_HEADER]: accessToken }),
	};
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const ends = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
	try {
		return await fetch(origin + path, { ...init, headers, redirect: "manual", signal: ends });
	} catch {
		return undefined;
	}
}
