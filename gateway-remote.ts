// A gateway's connections to its remote Pi. They are its own, so closing it ends every request under way. It follows no
// redirect (`node:http` doesn't): the credentials go to the Pi's own origin alone.

import {
	type ClientRequest,
	Agent as HttpAgent,
	request as httpRequest,
	type IncomingMessage,
	type OutgoingHttpHeaders,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { urlToHttpOptions } from "node:url";
import { accessAsks } from "./remote-pi.ts";

/** The remote Pi as a gateway reaches it (see the file's head). */
export class GatewayRemote {
	readonly #target: URL;
	readonly #agent: HttpAgent;
	readonly #accessRefused: (accessToken: string) => void;

	/** At the origin `target`; `accessRefused` is told each access token Cloudflare Access turned away. */
	constructor(target: URL, accessRefused: (accessToken: string) => void) {
		this.#target = target;
		const options = { keepAlive: true, timeout: IDLE_MS };
		this.#agent = target.protocol === "https:" ? new HttpsAgent(options) : new HttpAgent(options);
		this.#accessRefused = accessRefused;
	}

	/** Asks what the page's `request` asks, with `headers`. */
	ask({ method, url }: IncomingMessage, headers: OutgoingHttpHeaders): ClientRequest {
		const send = this.#target.protocol === "https:" ? httpsRequest : httpRequest;
		return send({ ...urlToHttpOptions(this.#target), path: url, method, headers, agent: this.#agent });
	}

	/** Whether Cloudflare Access gave `answer`, not the Pi; it then turned away `accessToken`, what was asked with. */
	turnedAway(answer: IncomingMessage, accessToken: string | undefined): boolean {
		const headers = new Headers();
		for (const name of ["www-authenticate", "location"] as const) {
			const value = answer.headers[name];
			if (value !== undefined) headers.set(name, value);
		}
		if (accessAsks(answer.statusCode ?? 0, headers) === undefined) return false;
		if (accessToken !== undefined) this.#accessRefused(accessToken);
		return true;
	}

	/** Ends every request under way. */
	close(): void {
		this.#agent.destroy();
	}
}

/** How long a connection waits for the next request, as Node's own agent has it. */
const IDLE_MS = 5000;
