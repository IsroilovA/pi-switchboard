// The heads of what passes a gateway, rewritten on the way: the Pi sees its own address and its own sign-in, the page
// the gateway's address and a stand-in. The page never holds a credential: the stand-in is its sign-in's id with a secret
// of the gateway's, good here alone, and a request with any other sign-in goes no further.

import { createHmac } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { TOKEN_PROTOCOL } from "@earendil-works/pi-roam/v1";
import type { RequestCredentials } from "./credential.ts";
import { ACCESS_HEADER } from "./remote-pi.ts";
import { sameText } from "./same-text.ts";

/** What a gateway adds to a request: always a sign-in, and Cloudflare Access's token where one is needed. */
export type GatewayCredentials = RequestCredentials & { readonly token: string };

/** Rewrites the heads between the page at one origin and the Pi at another (see the file's head). */
export class GatewayHeads {
	readonly #origin: string;
	readonly #target: URL;
	/** The stand-in's secret. */
	readonly #secret: string;
	/** The Pi's origin wherever a header names it, as a WebSocket's too; not one that only starts like it. */
	readonly #targetNamed: RegExp;
	/** What stands there for the page. */
	readonly #originNamed: string;

	/** Between the gateway's `origin` and the Pi's `target`; `key` makes the stand-in, which holds as long as it stays. */
	constructor(origin: string, target: URL, key: Uint8Array) {
		this.#origin = origin;
		this.#target = target;
		this.#secret = createHmac("sha256", key).update("stand-in").digest("base64url");
		const secure = target.protocol === "https:" ? "s" : "";
		const escaped = target.host.replace(/[.[\]]/g, "\\$&");
		this.#targetNamed = new RegExp(`\\b(http|ws)${secure}://${escaped}(?![\\w.:-])`, "g");
		this.#originNamed = `$1://${new URL(origin).host}`;
	}

	/** What the page holds in place of the sign-in `token`: its id, which the page reads, and the gateway's secret. */
	standInOf(token: string): string {
		const dot = token.indexOf(".");
		// A sign-in without an id is all secret: nothing of it goes to the page.
		return `${dot === -1 ? "switchboard" : token.slice(0, dot)}.${this.#secret}`;
	}

	/** A request's headers as the Pi gets them; `undefined` when it carries a sign-in that is not the stand-in. */
	toPi(from: IncomingHttpHeaders, { token, accessToken }: GatewayCredentials): OutgoingHttpHeaders | undefined {
		const headers = endToEnd(from);
		delete headers.cookie;
		delete headers[ACCESS_HEADER];
		// Node took the body's chunks apart, and makes new ones only when told: a GET's body would go out unmarked, read by
		// the Pi as the connection's next request.
		if (from["transfer-encoding"] !== undefined) headers["transfer-encoding"] = "chunked";
		headers.host = this.#target.host;
		if (from.origin !== undefined) headers.origin = this.#target.origin;
		if (from.referer?.startsWith(`${this.#origin}/`)) {
			headers.referer = this.#target.origin + from.referer.slice(this.#origin.length);
		}
		const standIn = this.standInOf(token);
		// A request without a sign-in stays without: what the Pi shows to anyone it shows so here.
		if (from.authorization !== undefined) {
			const given = /^Bearer\s+(\S+)$/i.exec(from.authorization)?.[1];
			if (given === undefined || !sameText(given, standIn)) return undefined;
			headers.authorization = `Bearer ${token}`;
		}
		const protocols = from["sec-websocket-protocol"];
		if (protocols !== undefined) {
			const offered = itemsOf(protocols);
			const carried = offered.filter((each) => each.startsWith(TOKEN_PROTOCOL));
			if (!carried.every((each) => sameText(each, TOKEN_PROTOCOL + standIn))) return undefined;
			headers["sec-websocket-protocol"] = offered
				.map((each) => (carried.includes(each) ? TOKEN_PROTOCOL + token : each))
				.join(", ");
		}
		if (accessToken !== undefined) headers[ACCESS_HEADER] = accessToken;
		return headers;
	}

	/** An answer's headers as the page gets them. */
	toPage(from: IncomingHttpHeaders): OutgoingHttpHeaders {
		const headers = endToEnd(from);
		for (const name of KEPT_FROM_PAGE) delete headers[name];
		for (const name of NAMING_ORIGIN) {
			const value = headers[name];
			if (typeof value === "string") headers[name] = value.replace(this.#targetNamed, this.#originNamed);
		}
		// Pi Roam never chooses the one that carries the sign-in. A Pi that does would hand it to the page.
		if (headers["sec-websocket-protocol"]?.toString().startsWith(TOKEN_PROTOCOL)) {
			delete headers["sec-websocket-protocol"];
		}
		return headers;
	}
}

/**
 * The status of the Pi's `answer`, `undefined` when it is none a final answer can have (a trust boundary: Node hands on
 * any three digits, and throws on passing some of them on).
 */
export function statusOf({ statusCode = 0 }: IncomingMessage): number | undefined {
	return statusCode >= 200 && statusCode <= 599 ? statusCode : undefined;
}

/** `from` without the headers of one connection alone. */
function endToEnd(from: IncomingHttpHeaders): OutgoingHttpHeaders {
	const headers: OutgoingHttpHeaders = { ...from };
	for (const name of [...HOP_BY_HOP, ...itemsOf(from.connection?.toLowerCase())]) {
		// The body's length is never one connection's, whatever `Connection` says: without it the body has no end.
		if (name !== "content-length") delete headers[name];
	}
	return headers;
}

/** The headers of one connection alone. */
const HOP_BY_HOP = [
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
];

/** The Pi's headers the page doesn't get: its cookies, and what speaks for the Pi's own host. */
const KEPT_FROM_PAGE = ["set-cookie", "strict-transport-security", "alt-svc", "nel", "report-to"];

/** The headers that may name the Pi's own origin, which the page reaches at the gateway's. */
const NAMING_ORIGIN = ["content-security-policy", "location", "link", "access-control-allow-origin"];

/** A comma-separated header's items. */
function itemsOf(value = ""): string[] {
	return value
		.split(",")
		.map((each) => each.trim())
		.filter((each) => each !== "");
}
