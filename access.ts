// Cloudflare Access in front of a remote Pi, through its Managed OAuth: the person approves in their browser on
// Cloudflare's own page, and Cloudflare sends the browser back to this computer (authorization code with PKCE, a public
// client registered for each approval). What the Pi's address answers is untrusted.
//
// The browser returns to a loopback listener of this file's own, not to Pi's callback through Auth's `catchRedirect`:
// that one answers at the address the person's page is open at, and Cloudflare's setting for apps on a computer allows
// loopback addresses alone.

import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { OAUTH_PAGE_STYLE } from "@earendil-works/pi-roam/v1/server";
import { returnPageHtml } from "@earendil-works/pi-roam/v1/server/auth";
import { boundedJson } from "./bounded-json.ts";
import type { AccessGrant } from "./credential.ts";
import { sameText } from "./same-text.ts";

/** An approval under way: the page to open, and the grant once the person approved. `close` gives it up. */
export type Approval = { readonly url: string; readonly grant: Promise<AccessGrant>; close(): void };

/**
 * Why no grant came: `notOffered`, no Managed OAuth there, or not for apps on a computer; `refused`, by the person or
 * Cloudflare; `expired`, not approved in time or given up; `failed`, anything else, which may pass.
 */
export class AccessError extends Error {
	readonly reason: "notOffered" | "refused" | "expired" | "failed";
	constructor(reason: AccessError["reason"], detail: string) {
		super(`Cloudflare Access: ${detail}`);
		this.reason = reason;
	}
}

/** A grant is renewed this long before its access token ends, or a quarter of its time when it lasts only minutes. */
const RENEW_BEFORE_MS = 2 * 60_000;

/** Whether `origin` is Cloudflare Access's: a team's, though not whose. */
export function isAccessOrigin(origin: string): boolean {
	return /^https:\/\/([a-z0-9-]+\.)+cloudflareaccess\.com$/.test(origin);
}

/** Starts an approval for the Pi at `origin`. */
export async function approve(origin: string): Promise<Approval> {
	const server = await discover(origin);
	const state = randomBytes(24).toString("base64url");
	const back = new BrowserReturn(state, server.issuer);
	try {
		const redirect = await back.listen();
		const clientId = await register(server.register, redirect);
		const verifier = randomBytes(32).toString("base64url");
		const url = new URL(server.authorize);
		const query = {
			response_type: "code",
			client_id: clientId,
			redirect_uri: redirect,
			state,
			code_challenge: createHash("sha256").update(verifier).digest("base64url"),
			code_challenge_method: "S256",
			resource: origin,
		};
		for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
		const grant = back.code.then((code) =>
			grantFrom(server.token, clientId, origin, {
				grant_type: "authorization_code",
				code,
				redirect_uri: redirect,
				code_verifier: verifier,
			}),
		);
		// Whoever gives the approval up needn't hear that no grant came.
		grant.catch(() => {});
		return { url: url.href, grant, close: () => back.close() };
	} catch (error) {
		back.close();
		throw error;
	}
}

/** `grant` renewed. `refused`: the approval ended, and the person has to approve again. */
export async function renew(grant: AccessGrant): Promise<AccessGrant> {
	if (grant.refreshToken === null) throw new AccessError("refused", "no refresh token");
	const renewed = await grantFrom(grant.tokenEndpoint, grant.clientId, grant.resource, {
		grant_type: "refresh_token",
		refresh_token: grant.refreshToken,
	});
	return { ...renewed, refreshToken: renewed.refreshToken ?? grant.refreshToken };
}

/** An authorization server: its name, and where it asks the person, answers tokens and registers clients. */
type AuthorizationServer = {
	readonly issuer: string;
	readonly authorize: string;
	readonly token: string;
	readonly register: string;
};

/**
 * The authorization server the Pi's address names. All of it must be at one origin, the Pi's own or a Cloudflare Access
 * team's. Anyone may have a team, so this doesn't prove whose it is; but were the parts apart, a hostile address could
 * have the person approve at a real team and the code sent to itself.
 */
async function discover(origin: string): Promise<AuthorizationServer> {
	const { status, value } = await ask(`${origin}/.well-known/oauth-authorization-server`, {});
	if (mayPass(status)) throw new AccessError("failed", `its details answered ${status}`);
	const addressOf = (name: string): string => {
		const address = value?.[name];
		if (status !== 200 || typeof address !== "string" || !URL.canParse(address)) {
			throw new AccessError("notOffered", `its details name no ${name}`);
		}
		return address;
	};
	const server = {
		issuer: addressOf("issuer"),
		authorize: addressOf("authorization_endpoint"),
		token: addressOf("token_endpoint"),
		register: addressOf("registration_endpoint"),
	};
	const { origin: at } = new URL(server.issuer);
	const apart = Object.values(server).some((address) => new URL(address).origin !== at);
	if (apart || (at !== origin && !isAccessOrigin(at))) {
		throw new AccessError("failed", "its details name addresses that don't belong together");
	}
	return server;
}

/** Registers this approval's client at `endpoint`; its id. */
async function register(endpoint: string, redirect: string): Promise<string> {
	const { status, value } = await ask(endpoint, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Pi Switchboard",
			redirect_uris: [redirect],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	if (mayPass(status)) throw new AccessError("failed", `registering answered ${status}`);
	const { client_id: clientId } = value ?? {};
	if (status >= 300 || typeof clientId !== "string") {
		throw new AccessError("notOffered", `registering answered ${status}`);
	}
	return clientId;
}

/** The grant `endpoint` answers for `fields`: an approval's code, or a refresh token. */
async function grantFrom(
	endpoint: string,
	clientId: string,
	resource: string,
	fields: Record<string, string>,
): Promise<AccessGrant> {
	const { status, value } = await ask(endpoint, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ ...fields, client_id: clientId, resource }).toString(),
	});
	if (status >= 400 && !mayPass(status)) throw new AccessError("refused", `tokens answered ${status}`);
	const { access_token: accessToken, refresh_token: refreshToken, expires_in: lasts } = value ?? {};
	// It is sent back as a header, which takes visible characters alone.
	if (status !== 200 || typeof accessToken !== "string" || !/^[\x21-\x7e]+$/.test(accessToken)) {
		throw new AccessError("failed", `tokens answered ${status}, without a usable one`);
	}
	const lastsMs = secondsOf(lasts) * 1000;
	const expiresAt = Date.now() + lastsMs;
	return {
		accessToken,
		refreshToken: typeof refreshToken === "string" ? refreshToken : null,
		renewAt: expiresAt - Math.min(RENEW_BEFORE_MS, Math.floor(lastsMs / 4)),
		expiresAt,
		clientId,
		tokenEndpoint: endpoint,
		resource,
	};
}

/** No access token lasts longer (a year, in seconds): a server naming more is not taken at its word. */
const LONGEST_S = 365 * 24 * 60 * 60;

/** How many whole seconds a token lasts, as the server says it; 15 minutes when it says nothing usable. */
function secondsOf(lasts: unknown): number {
	const usable = typeof lasts === "number" && lasts > 0 && lasts <= LONGEST_S;
	return usable ? Math.floor(lasts) : 15 * 60;
}

/** Whether `status` says the server is in trouble or busy, not what it thinks of the request. */
function mayPass(status: number): boolean {
	return status === 429 || status >= 500;
}

/** How long Cloudflare has to answer. */
export const ACCESS_TIMEOUT_MS = 15_000;

/** What `url` answers to one request, following no redirect. */
async function ask(
	url: string,
	init: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string },
): Promise<{ readonly status: number; readonly value: Readonly<Record<string, unknown>> | undefined }> {
	const headers = { accept: "application/json", ...init.headers };
	const signal = AbortSignal.timeout(ACCESS_TIMEOUT_MS);
	const answer = await fetch(url, { ...init, headers, redirect: "manual", signal }).catch(() => undefined);
	if (answer === undefined) throw new AccessError("failed", "it could not be reached");
	return { status: answer.status, value: await boundedJson(answer) };
}

/** How long the person has to approve. */
const APPROVAL_MS = 10 * 60_000;

const CALLBACK_PATH = "/callback";

/** As Auth's own callback answers: the address holds a code, so nothing is loaded, kept or told where it came from. */
const PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"referrer-policy": "no-referrer",
	"content-security-policy": `default-src 'none'; style-src 'sha256-${createHash("sha256").update(OAUTH_PAGE_STYLE).digest("base64")}'; frame-ancestors 'none'; sandbox`,
	connection: "close",
};

/** The browser's return from Cloudflare's page: a listener on this computer, open until it came or was given up. */
class BrowserReturn {
	readonly #state: string;
	readonly #issuer: string;
	readonly #server = createServer((request, response) => this.#answer(request, response));
	readonly #code = Promise.withResolvers<string>();
	#deadline: ReturnType<typeof setTimeout> | undefined;

	/** Takes the return that carries `state`, from `issuer`. */
	constructor(state: string, issuer: string) {
		this.#state = state;
		this.#issuer = issuer;
		// Given up before anyone waits for it: nobody has to hear.
		this.code.catch(() => {});
	}

	/** The code the browser brings; an `AccessError` when it brings none. */
	get code(): Promise<string> {
		return this.#code.promise;
	}

	/** Starts listening; the address the browser is to come back to. */
	async listen(): Promise<string> {
		await new Promise<void>((resolve, reject) => {
			// Heard for as long as it listens: an error nobody hears ends the whole Pi.
			this.#server.on("error", reject);
			this.#server.listen(0, "127.0.0.1", resolve);
		});
		this.#deadline = setTimeout(() => this.#end("not approved in time"), APPROVAL_MS);
		// A TCP server's address is never a pipe's name.
		return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}${CALLBACK_PATH}`;
	}

	/** Stops listening; `code` fails unless it came. */
	close(): void {
		this.#end("given up");
	}

	#end(why: string): void {
		clearTimeout(this.#deadline);
		this.#code.reject(new AccessError("expired", why));
		this.#server.close();
		this.#server.closeAllConnections();
	}

	#answer(request: IncomingMessage, response: ServerResponse): void {
		// Any page or program can reach this port, with any address: one that can't be read must not throw here, where it
		// would end the whole Pi. Only the browser sent to Cloudflare knows the state.
		const address = URL.parse(`http://127.0.0.1${request.url}`);
		const searchParams = address?.searchParams ?? new URLSearchParams();
		if (
			request.method !== "GET" ||
			address?.pathname !== CALLBACK_PATH ||
			!sameText(searchParams.get("state") ?? "", this.#state)
		) {
			response.writeHead(404).end();
			return;
		}
		const returned = this.#read(searchParams);
		if (typeof returned === "string") this.#code.resolve(returned);
		else this.#code.reject(returned);
		// One return is taken; its page still goes out.
		this.#server.close();
		response.once("close", () => this.close());
		response.writeHead(200, PAGE_HEADERS).end(returnPageHtml(typeof returned === "string" ? "received" : "failed"));
	}

	/** The code a return brings, or why it brings none. */
	#read(query: URLSearchParams): string | AccessError {
		const issuer = query.get("iss");
		if (issuer !== null && issuer !== this.#issuer)
			return new AccessError("failed", "the return is another server's");
		const code = query.get("code");
		if (code !== null && code !== "") return code;
		return query.get("error") === "access_denied"
			? new AccessError("refused", "not approved")
			: new AccessError("failed", "the return brought no code");
	}
}
