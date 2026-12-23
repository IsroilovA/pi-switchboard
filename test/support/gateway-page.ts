// A gateway in front of a remote Pi that answers as a test says, and the page at the gateway: requests and WebSockets as
// written, with whatever headers a browser would not let a page set. `StandInPi` is the honest Pi; this one is not.

import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, request, type Server, type ServerResponse } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { type Gateway, type GatewayOptions, openGateway } from "../../gateway.ts";
import type { GatewayCredentials } from "../../gateway-heads.ts";

/** The real sign-in at the remote Pi, which the page must never see. */
export const TOKEN = "sign-in-1.real-secret";

/** A request the remote Pi got. */
export type Seen = {
	readonly method: string;
	readonly url: string;
	readonly headers: IncomingMessage["headers"];
	readonly body: string;
};

/** An answer the page got. */
export type Answer = { readonly status: number; readonly headers: IncomingMessage["headers"]; readonly body: string };

/** What the page sends. */
export type Sent = {
	readonly method?: string;
	readonly headers?: Readonly<Record<string, string | undefined>>;
	readonly body?: string;
};

export class GatewayPage {
	/** What the remote Pi got, oldest first. */
	readonly seen: Seen[] = [];
	/** What the gateway's requests carry now. */
	credentials: () => Promise<GatewayCredentials | undefined> = async () => ({ token: TOKEN, accessToken: "access-1" });
	/** The access tokens the gateway told as turned away. */
	readonly refused: string[] = [];
	/** Answers a request, once its body came. */
	answer: (request: IncomingMessage, response: ServerResponse) => void = (_request, response) => response.end("ok");
	/** Answers a WebSocket's handshake: by default one that echoes the bytes it gets. */
	upgrade: (request: IncomingMessage, socket: Socket) => void = (request, socket) => {
		socket.write(accepting(request));
		socket.pipe(socket);
	};
	readonly key = randomBytes(32);
	gateway!: Gateway;
	/** The remote Pi, for a test that answers below its requests. */
	readonly remote: Server = createServer({ keepAliveTimeout: 0 });
	/** Every connection the remote Pi took. */
	readonly #sockets = new Set<Socket>();
	/** The connections the page holds itself: `write`'s and `socket`'s. */
	readonly #pageSockets: Socket[] = [];

	/** Starts the remote Pi and a gateway to it. */
	static async open(): Promise<GatewayPage> {
		const page = new GatewayPage();
		await page.#start();
		return page;
	}

	/** How many connections the remote Pi took. */
	get connections(): number {
		return this.#sockets.size;
	}

	/** The remote Pi's origin. */
	get target(): string {
		return `http://127.0.0.1:${(this.remote.address() as AddressInfo).port}`;
	}

	/** Opens another gateway to the remote Pi, as after a restart: the page's from now on. */
	async reopen(port: number | null, options: Partial<GatewayOptions> = {}): Promise<void> {
		this.gateway = await openGateway({
			target: this.target,
			key: this.key,
			port,
			credentials: () => this.credentials(),
			accessRefused: (accessToken) => this.refused.push(accessToken),
			...options,
		});
	}

	/** Closes both, and every connection of the page's a test left open. */
	async close(): Promise<void> {
		for (const socket of this.#pageSockets) socket.destroy();
		await Promise.all([this.gateway.close(), this.stopRemote()]);
	}

	/** Stops the remote Pi. */
	async stopRemote(): Promise<void> {
		// All of them: the server no longer counts a WebSocket's as its own.
		for (const socket of this.#sockets) socket.destroy();
		await new Promise((resolve) => this.remote.close(resolve));
	}

	/** Sends a request to `path` at the gateway. */
	async ask(path: string, { method = "GET", headers = {}, body }: Sent = {}): Promise<Answer> {
		const sent = request(this.gateway.origin + path, { method, headers, agent: false });
		sent.end(body);
		const [response] = (await once(sent, "response")) as [IncomingMessage];
		return { status: response.statusCode!, headers: response.headers, body: await textOf(response) };
	}

	/** The path that exchanges a fresh pass. */
	passPath(): string {
		return this.gateway.pass().slice(this.gateway.origin.length);
	}

	/** The page's cookie, from a fresh pass. */
	async cookie(): Promise<string> {
		const { headers } = await this.ask(this.passPath());
		return headers["set-cookie"]![0]!.split(";")[0]!;
	}

	/** What the page holds as its sign-in, as the app asks for it. */
	async signIn(cookie: string): Promise<string> {
		const headers = { cookie, origin: this.gateway.origin };
		const { body } = await this.ask("/_pi-roam/sign-in/radius/", { method: "POST", headers, body: '{"token":""}' });
		return (JSON.parse(body) as { readonly token: string }).token;
	}

	/** A connection to the gateway, `text` written on it. */
	async write(text: string): Promise<Socket> {
		const socket = connect(this.gateway.port, "127.0.0.1");
		this.#pageSockets.push(socket);
		socket.on("error", () => {});
		await once(socket, "connect");
		socket.write(text);
		return socket;
	}

	/** Asks for a WebSocket at the gateway: the status it is answered with and, once open, its connection. */
	async socket(headers: Readonly<Record<string, string>>): Promise<{ status: number; socket?: Socket }> {
		const sent = request(`${this.gateway.origin}/chord`, { headers: { ...HANDSHAKE, ...headers }, agent: false });
		sent.end();
		return new Promise((resolve, reject) => {
			sent.on("response", (response) => {
				response.resume();
				resolve({ status: response.statusCode! });
			});
			sent.on("upgrade", (response, socket, first) => {
				socket.on("error", () => {});
				this.#pageSockets.push(socket);
				socket.unshift(first);
				resolve({ status: response.statusCode!, socket });
			});
			sent.on("error", reject);
		});
	}

	async #start(): Promise<void> {
		this.remote.on("connection", (socket) => this.#sockets.add(socket));
		this.remote.on("request", async (incoming, response) => {
			const { method, url, headers } = incoming;
			// A request the gateway ended midway is one the remote Pi didn't get.
			const body = await textOf(incoming).catch(() => undefined);
			if (body === undefined) return;
			this.seen.push({ method: method!, url: url!, headers, body });
			this.answer(incoming, response);
		});
		this.remote.on("upgrade", (incoming, socket: Socket) => {
			socket.on("error", () => {});
			this.seen.push({ method: "UPGRADE", url: incoming.url!, headers: incoming.headers, body: "" });
			this.upgrade(incoming, socket);
		});
		this.remote.listen(0, "127.0.0.1");
		await once(this.remote, "listening");
		await this.reopen(null);
	}
}

/** The answer that opens the WebSocket `request` asks for. */
export function accepting(request: IncomingMessage): string {
	const accept = createHash("sha1")
		.update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
		.digest("base64");
	const lines = ["Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`];
	return ["HTTP/1.1 101 Switching Protocols", ...lines, "", ""].join("\r\n");
}

/** All of `message`'s body, or of a socket until its end. */
export async function textOf(message: IncomingMessage | Socket): Promise<string> {
	let text = "";
	for await (const chunk of message) text += String(chunk);
	return text;
}

/** The head of a request at the page's gateway starting with `line` (`GET /`), for `GatewayPage.write`. */
export function headOf(page: GatewayPage, line: string, headers: Readonly<Record<string, string>>): string {
	const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
	return [`${line} HTTP/1.1`, `Host: 127.0.0.1:${page.gateway.port}`, ...lines, "", ""].join("\r\n");
}

/** What every WebSocket's handshake has. */
const HANDSHAKE = {
	connection: "Upgrade",
	upgrade: "websocket",
	"sec-websocket-version": "13",
	"sec-websocket-key": "dGVzdA==",
};
