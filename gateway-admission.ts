// Whom a gateway lets in. Any program on this computer and any website open in a browser can reach its port, so a
// request is let in only when it names the gateway's own address as its host, doesn't come from another site, and holds
// the gateway's cookie. A one-time pass is exchanged for the cookie; only the owner's own Pi hands out passes.
//
// The cookie is signed for one port. A browser sends a cookie to a host whatever the port, so a program that listens
// where the gateway once did can be sent it, and after a restart at another port it opens nothing there. One case stays:
// a program that is sent the cookie of the port in use now (it listened there while this Pi was down, or the page loaded
// something from it at another port of 127.0.0.1) can use it until it ends. Only a program already running on this
// computer can do that, and the owner's own can ask this Pi for a pass anyway.

import { createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { COOKIE_LASTS_MS } from "./mac-app.ts";
import { sameText } from "./same-text.ts";

/** Lets requests in to the gateway at one port (see the file's head). */
export class GatewayAdmission {
	/** The gateway's own address. */
	readonly origin: string;
	readonly #host: string;
	readonly #key: Uint8Array;
	/** The passes not used yet, each with when it ends. */
	readonly #passes = new Map<string, number>();

	/** At `port` of this computer, signing with `key`: a cookie holds as long as both stay, over restarts too. */
	constructor(port: number, key: Uint8Array) {
		this.#host = `127.0.0.1:${port}`;
		this.origin = `http://${this.#host}`;
		this.#key = key;
	}

	/** A new pass: exchanged once, within a minute. */
	newPass(): string {
		const now = Date.now();
		for (const [pass, ends] of this.#passes) if (ends <= now) this.#passes.delete(pass);
		const pass = randomBytes(32).toString("base64url");
		this.#passes.set(pass, now + PASS_LASTS_MS);
		return pass;
	}

	/** Uses up `pass`: the `Set-Cookie` it is exchanged for, `undefined` when it is none or ended. */
	exchange(pass: string): string | undefined {
		const ends = this.#passes.get(pass);
		this.#passes.delete(pass);
		if (ends === undefined || ends <= Date.now()) return undefined;
		const until = String(Date.now() + COOKIE_LASTS_MS);
		const maxAge = COOKIE_LASTS_MS / 1000;
		return `${COOKIE}=${until}.${this.#signature(until)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
	}

	/** Whether `request` names this address as its host and comes from its page, or from no site at all. */
	isOwn({ headers }: IncomingMessage): boolean {
		const site = headers["sec-fetch-site"];
		return (
			headers.host === this.#host &&
			(headers.origin === undefined || headers.origin === this.origin) &&
			(site === undefined || site === "same-origin" || site === "none")
		);
	}

	/** Whether `request` holds a cookie this gateway gave that has not ended. */
	holdsCookie({ headers }: IncomingMessage): boolean {
		const cookies = headers.cookie?.split(";").map((each) => each.trim()) ?? [];
		const value = cookies.find((each) => each.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
		const [until = "", signature = ""] = value.split(".");
		return sameText(signature, this.#signature(until)) && Number(until) > Date.now();
	}

	/** Signs a cookie's end for this port. */
	#signature(until: string): string {
		return createHmac("sha256", this.#key).update(`cookie ${this.#host} ${until}`).digest("base64url");
	}
}

/** How long a pass lasts. */
const PASS_LASTS_MS = 60_000;

/** The cookie's name. */
const COOKIE = "pi-switchboard";
