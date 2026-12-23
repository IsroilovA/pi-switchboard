// A stand-in for a remote Pi on this computer: its sign-in and invite links, `/signed-in`, `/sign-out`, a page and a
// WebSocket that echoes, and in front of it, when asked, Cloudflare Access with Managed OAuth. It keeps what it was asked.

import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

/** How Cloudflare Access stands in front: not at all, for apps too, or for browsers alone. */
export type Front = "open" | "managedOAuth" | "browserOnly";

/** A request the stand-in got. */
export type Asked = {
	readonly method: string;
	readonly path: string;
	readonly headers: IncomingMessage["headers"];
	readonly body: string;
};

/** What it answers a request. */
type Answer = { readonly status: number; readonly value: unknown; readonly headers?: Record<string, string> };

/** The stand-in: see the file's head. */
export class StandInPi {
	front: Front = "open";
	/** What it was asked, oldest first. */
	readonly asked: Asked[] = [];
	/** The sign-ins that stand. */
	readonly signIns = new Set<string>();
	/** The access tokens Cloudflare takes now. */
	readonly accessTokens = new Set<string>();
	/** How often each refresh token was used. Cloudflare may take one once: a second use is refused. */
	readonly refreshes = new Map<string, number>();
	/** Seconds an access token lasts. */
	accessLasts = 900;
	/** Waited for before a request of this path is answered. */
	readonly holds = new Map<string, Promise<void>>();
	/** Answers every request with this status instead, when set (a proxy's 502). */
	broken: number | undefined;
	readonly #links = new Map<string, { readonly note?: string }>();
	#server: Server | undefined;
	#port = 0;
	readonly #sockets = new Set<Duplex>();

	/** Starts one. */
	static async start(): Promise<StandInPi> {
		const pi = new StandInPi();
		await pi.up();
		return pi;
	}

	get origin(): string {
		return `http://127.0.0.1:${this.#port}`;
	}

	/** A fresh "Sign in another device" link. */
	signInLink(): string {
		const secret = `ann.${randomUUID()}`;
		this.#links.set(secret, {});
		return `${this.origin}/_pi-roam/sign-in/link/#${secret}`;
	}

	/** A fresh invite link: it asks a newcomer's name, offering `note`. */
	inviteLink(note: string): string {
		const secret = randomUUID();
		this.#links.set(secret, { note });
		return `${this.origin}/_pi-roam/invite/#${secret}`;
	}

	/** Ends every access token: the next request with one is turned away until it is renewed. */
	endAccess(): void {
		this.accessTokens.clear();
	}

	/** Starts listening, at the port it had before. */
	async up(): Promise<void> {
		const server = createServer((request, response) => void this.#answer(request, response));
		server.on("upgrade", (request, socket) => this.#upgrade(request, socket));
		await new Promise<void>((resolve) => server.listen(this.#port, "127.0.0.1", resolve));
		this.#port = (server.address() as AddressInfo).port;
		this.#server = server;
	}

	/** Stops listening and drops its connections. */
	async down(): Promise<void> {
		const server = this.#server;
		this.#server = undefined;
		for (const socket of this.#sockets) socket.destroy();
		server?.closeAllConnections();
		await new Promise((resolve) => (server === undefined ? resolve(undefined) : server.close(resolve)));
	}

	async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const body = Buffer.concat(chunks).toString();
		const path = new URL(request.url!, this.origin).pathname;
		this.asked.push({ method: request.method!, path, headers: request.headers, body });
		await this.holds.get(path);
		const { status, value, headers } = this.#answerTo(path, request.headers, body);
		response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
	}

	#answerTo(path: string, headers: IncomingMessage["headers"], body: string): Answer {
		if (this.broken !== undefined) return { status: this.broken, value: {} };
		if (this.front === "managedOAuth" && (path.startsWith("/oauth/") || path.startsWith("/.well-known/"))) {
			return this.#oauth(path, body);
		}
		if (this.front !== "open" && !this.accessTokens.has(String(headers["cf-access-token"]))) {
			const metadata = `resource_metadata="${this.origin}/.well-known/x"`;
			if (this.front === "managedOAuth") {
				return { status: 401, value: {}, headers: { "www-authenticate": `Bearer realm="OAuth", ${metadata}` } };
			}
			const location = "https://team.cloudflareaccess.com/x";
			return { status: 302, value: {}, headers: { "www-authenticate": `Cloudflare-Access ${metadata}`, location } };
		}
		const token = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1] ?? "";
		switch (path) {
			case "/_pi-roam/signed-in":
				return { status: this.signIns.has(token) ? 200 : 401, value: null };
			case "/_pi-roam/sign-out":
				return { status: this.signIns.delete(token) ? 200 : 401, value: null };
			case "/_pi-roam/sign-in/link/":
			case "/_pi-roam/invite/":
				return this.#redeem(body);
			default:
				return { status: 200, value: "the page" };
		}
	}

	#redeem(body: string): Answer {
		const { token, name } = JSON.parse(body) as { readonly token: string; readonly name?: string };
		const link = this.#links.get(token);
		if (link === undefined) return { status: 403, value: { refused: "invalid" } };
		if (link.note !== undefined && name === undefined) return { status: 200, value: { ask: { note: link.note } } };
		this.#links.delete(token);
		const signIn = `${randomUUID()}.secret`;
		this.signIns.add(signIn);
		return { status: 200, value: { token: signIn, open: "/" } };
	}

	#oauth(path: string, body: string): Answer {
		if (path === "/.well-known/oauth-authorization-server") {
			const at = (name: string) => `${this.origin}/oauth/${name}`;
			const value = {
				issuer: this.origin,
				authorization_endpoint: at("authorize"),
				token_endpoint: at("token"),
				registration_endpoint: at("register"),
			};
			return { status: 200, value };
		}
		if (path === "/oauth/register") return { status: 201, value: { client_id: "client" } };
		const refresh = new URLSearchParams(body).get("refresh_token");
		if (refresh !== null) {
			const used = (this.refreshes.get(refresh) ?? 0) + 1;
			this.refreshes.set(refresh, used);
			if (used > 1) return { status: 400, value: { error: "invalid_grant" } };
		}
		const accessToken = `oauth:${randomUUID()}`;
		this.accessTokens.add(accessToken);
		return {
			status: 200,
			value: { access_token: accessToken, refresh_token: randomUUID(), expires_in: this.accessLasts },
		};
	}

	#upgrade(request: IncomingMessage, socket: Duplex): void {
		this.asked.push({ method: "UPGRADE", path: request.url!, headers: request.headers, body: "" });
		this.#sockets.add(socket);
		socket.on("error", () => socket.destroy());
		socket.on("close", () => this.#sockets.delete(socket));
		if (this.front !== "open" && !this.accessTokens.has(String(request.headers["cf-access-token"]))) {
			socket.end(
				'HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer resource_metadata="x"\r\nContent-Length: 0\r\n\r\n',
			);
			return;
		}
		const accept = createHash("sha1")
			.update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
			.digest("base64");
		socket.write(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		socket.pipe(socket);
	}
}

/** Approves at Cloudflare as the browser would: goes to where the approval's address sends it back. */
export async function approveInBrowser(address: string): Promise<void> {
	const query = new URL(address).searchParams;
	const back = new URL(query.get("redirect_uri")!);
	back.searchParams.set("code", "code");
	back.searchParams.set("state", query.get("state")!);
	await fetch(back);
}
