// The gateway of one remote Pi: an address on this computer (127.0.0.1, a port of its own) where the Mac app opens the
// Pi's page. It passes the page's HTTP requests (`gateway-http.ts`) and WebSockets (`gateway-socket.ts`) on to the Pi,
// adds the credentials on the way (`gateway-heads.ts`), and lets in only who came with a pass (`gateway-admission.ts`).
//
// It asks for the credentials at each request, which may take a while (Cloudflare Access's token renewed first): who left
// meanwhile is passed on no more, so nothing reaches the Pi for a page or a gateway that is gone.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { GatewayAdmission } from "./gateway-admission.ts";
import { type GatewayCredentials, GatewayHeads } from "./gateway-heads.ts";
import { type Onward, passRequest, refuse } from "./gateway-http.ts";
import { GatewayRemote } from "./gateway-remote.ts";
import { type Handshake, isHandshake, passSocket, refuseSocket } from "./gateway-socket.ts";
import { EXCHANGE, lostPageAddress, SIGN_IN_PATHS, type SignInAnswer } from "./mac-app.ts";

/** What a gateway takes. */
export type GatewayOptions = {
	/** The remote Pi's origin. */
	readonly target: string;
	/** What it signs with, 32 random bytes kept with the Pi: an open page stays let in over a restart. */
	readonly key: Uint8Array;
	/** The port it had last, where the page finds its own storage again (`null`: none); another when it is taken. */
	readonly port: number | null;
	/** What requests carry now; `undefined` while the person has to sign in or approve. */
	credentials(): Promise<GatewayCredentials | undefined>;
	/** Told each access token Cloudflare Access turned away. */
	accessRefused(accessToken: string): void;
};

/** A remote Pi's gateway, open. */
export type Gateway = {
	readonly origin: string;
	readonly port: number;
	/** An address that opens the gateway once, within a minute. */
	pass(): string;
	/** Closes it, ending every request and WebSocket passing through. */
	close(): Promise<void>;
};

/** Opens a gateway. */
export async function openGateway(options: GatewayOptions): Promise<Gateway> {
	// No limit on how long a request takes to arrive: an upload may be large.
	const server = createServer({ requestTimeout: 0 });
	return new PiGateway(server, await listen(server, options.port), options);
}

/** A gateway on a listening server. */
class PiGateway implements Gateway {
	readonly origin: string;
	readonly port: number;
	readonly #server: Server;
	readonly #credentials: () => Promise<GatewayCredentials | undefined>;
	readonly #admission: GatewayAdmission;
	readonly #heads: GatewayHeads;
	readonly #remote: GatewayRemote;
	/** The pages' WebSocket connections: the server no longer counts them as its own. */
	readonly #clients = new Set<Socket>();

	constructor(server: Server, port: number, { target, key, credentials, accessRefused }: GatewayOptions) {
		const pi = new URL(target);
		this.port = port;
		this.#server = server;
		this.#credentials = credentials;
		this.#admission = new GatewayAdmission(port, key);
		this.origin = this.#admission.origin;
		this.#heads = new GatewayHeads(this.origin, pi, key);
		this.#remote = new GatewayRemote(pi, accessRefused);
		server.on("request", (request, response) => {
			this.#answer(request, response).catch(() => {
				// Part of an answer went out: only a broken connection tells the page that the rest is missing.
				if (response.headersSent) response.destroy();
				else refuse(response, 502);
			});
		});
		// Node's types give any stream here; a server's own connections are sockets.
		server.on("upgrade", (request, client: Socket, head) => {
			this.#clients.add(client);
			client.on("close", () => this.#clients.delete(client));
			// It closes after an error, which is all there is to do.
			client.on("error", () => {});
			this.#join({ request, client, head }).catch(() => refuseSocket(client, 502));
		});
	}

	pass(): string {
		return `${this.origin}${PASS_PATH}?${PASS}=${this.#admission.newPass()}`;
	}

	async close(): Promise<void> {
		const closed = new Promise((resolve) => this.#server.close(resolve));
		this.#server.closeAllConnections();
		for (const client of this.#clients) client.destroy();
		this.#remote.close();
		await closed;
	}

	/** Answers a request of whoever sent it (a trust boundary: the page, or any program or website). */
	async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const { url: route = "", method } = request;
		// A request may name a whole address instead of a path: a proxy's work, not a gateway's.
		if (!route.startsWith("/")) return refuse(response, 400);
		if (!this.#admission.isOwn(request)) return refuse(response, 403);
		const { pathname, searchParams } = new URL(this.origin + route);
		if (pathname === PASS_PATH && method === EXCHANGE.method) {
			const cookie = this.#admission.exchange(searchParams.get(PASS) ?? "");
			if (cookie === undefined) return refuse(response, 403);
			response.writeHead(EXCHANGE.status, { "set-cookie": cookie, "cache-control": "no-store" }).end();
			return;
		}
		if (!this.#admission.holdsCookie(request)) {
			if (method !== "GET" || request.headers["sec-fetch-mode"] !== "navigate") return refuse(response, 401);
			const location = lostPageAddress(this.port, route);
			response.writeHead(302, { location, "cache-control": "no-store" }).end();
			return;
		}
		if (SIGN_IN_PATHS.has(pathname) && method === "POST") return this.#signIn(request, response);
		const way = await this.#wayOn(request);
		if (way.kind === "refused") return refuse(response, way.status);
		if (way.kind === "onward") await passRequest(request, response, way, this.#remote, this.#heads);
	}

	/** Signs the page in: with the stand-in, good at this gateway alone. */
	async #signIn(request: IncomingMessage, response: ServerResponse): Promise<void> {
		request.resume();
		const credentials = await this.#credentials();
		if (credentials === undefined) return refuse(response, 503);
		const answer: SignInAnswer = { token: this.#heads.standInOf(credentials.token) };
		response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
		response.end(JSON.stringify(answer));
	}

	/** Joins a WebSocket of whoever asks for one (a trust boundary, as `#answer`). */
	async #join(handshake: Handshake): Promise<void> {
		const { request, client } = handshake;
		if (!request.url?.startsWith("/") || !isHandshake(request)) return refuseSocket(client, 400);
		// A browser always names the page a WebSocket is from.
		if (!this.#admission.isOwn(request) || request.headers.origin === undefined) return refuseSocket(client, 403);
		if (!this.#admission.holdsCookie(request)) return refuseSocket(client, 401);
		const way = await this.#wayOn(request);
		if (way.kind === "refused") return refuseSocket(client, way.status);
		if (way.kind === "onward") await passSocket(handshake, way, this.#remote, this.#heads);
	}

	/** How an admitted `request` goes on, with the credentials now. */
	async #wayOn({ headers, socket }: IncomingMessage): Promise<WayOn> {
		const credentials = await this.#credentials();
		// A WebSocket's connection that ended is not destroyed by itself: nothing reads it yet.
		if (socket.destroyed || socket.readableEnded) return { kind: "gone" };
		if (credentials === undefined) return { kind: "refused", status: 503 };
		const onward = this.#heads.toPi(headers, credentials);
		if (onward === undefined) return { kind: "refused", status: 401 };
		return { kind: "onward", headers: onward, accessToken: credentials.accessToken };
	}
}

/**
 * How a request goes on: `onward` to the Pi; `refused`, no credentials now (503) or a sign-in that is not the stand-in
 * (401); `gone`, whoever sent it left, or the gateway closed.
 */
type WayOn =
	| ({ readonly kind: "onward" } & Onward)
	| { readonly kind: "refused"; readonly status: 401 | 503 }
	| { readonly kind: "gone" };

/** Where a pass is exchanged: a path no Pi has, and the pass's name in its query. */
const PASS_PATH = "/_switchboard/pass";
const PASS = "pass";

/** Listens on this computer alone, at `port` or, when it is taken or `null`, at a free one: the port. */
async function listen(server: Server, port: number | null): Promise<number> {
	const at = (wanted: number) =>
		new Promise<number>((resolve, reject) => {
			server.once("error", reject);
			server.listen(wanted, "127.0.0.1", () => {
				server.off("error", reject);
				// Listening at a host and port, its address is one.
				resolve((server.address() as AddressInfo).port);
			});
		});
	const listening = await (port === null ? at(0) : at(port).catch(() => at(0)));
	// A connection it can't take (no file descriptors left) fails alone: unheard, the error would end the whole Pi.
	server.on("error", () => {});
	return listening;
}
