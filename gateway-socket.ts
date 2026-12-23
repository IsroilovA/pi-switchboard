// The WebSocket side of a gateway: one WebSocket of the page joined to the Pi's. Only the handshake is read and
// rewritten; after it the bytes pass both ways as they are.

import type { ClientRequest, IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { type GatewayHeads, statusOf } from "./gateway-heads.ts";
import type { Onward } from "./gateway-http.ts";
import type { GatewayRemote } from "./gateway-remote.ts";

/** A page's handshake for a WebSocket: its request, its connection and the first bytes after the request. */
export type Handshake = { readonly request: IncomingMessage; readonly client: Socket; readonly head: Buffer };

/** Whether `request` can be a WebSocket's handshake: one with a body would leave it to be read as something else. */
export function isHandshake({ method, headers }: IncomingMessage): boolean {
	return (
		method === "GET" &&
		headers.upgrade?.toLowerCase() === "websocket" &&
		headers["content-length"] === undefined &&
		headers["transfer-encoding"] === undefined
	);
}

/**
 * Passes a handshake on as `onward` says and joins the two WebSockets, or passes the Pi's refusal back. Rejects when the
 * Pi gave no answer: the caller refuses the handshake.
 */
export async function passSocket(
	{ request, client, head }: Handshake,
	onward: Onward,
	remote: GatewayRemote,
	heads: GatewayHeads,
): Promise<void> {
	const asked = remote.ask(request, { ...onward.headers, connection: "Upgrade", upgrade: "websocket" });
	// The page left, or the gateway closed. Once the Pi switched to the WebSocket it does nothing: `asked` is over.
	const leave = () => asked.destroy();
	client.once("end", leave).once("close", leave);
	const answered = answerTo(asked);
	asked.end();
	const answer = await answered;
	if (answer.kind === "refused") {
		const refused = remote.turnedAway(answer.answer, onward.accessToken) ? 503 : statusOf(answer.answer);
		asked.destroy();
		return refuseSocket(client, refused ?? 502);
	}
	const lines = Object.entries(heads.toPage(answer.answer.headers)).map(([name, value]) => `${name}: ${value}`);
	const start = ["HTTP/1.1 101 Switching Protocols", "connection: Upgrade", "upgrade: websocket", ...lines, "", ""];
	client.write(start.join("\r\n"));
	client.write(answer.first);
	answer.socket.write(head);
	join(client, answer.socket);
}

/** Answers a handshake with `status` alone and ends its connection. */
export function refuseSocket(client: Socket, status: number): void {
	client.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** The Pi's answer to a handshake: its connection, now a WebSocket, with the first bytes on it; or a refusal. */
type HandshakeAnswer =
	| { readonly kind: "joined"; readonly answer: IncomingMessage; readonly socket: Socket; readonly first: Buffer }
	| { readonly kind: "refused"; readonly answer: IncomingMessage };

/** The answer to the handshake `asked`; rejects when none comes. */
function answerTo(asked: ClientRequest): Promise<HandshakeAnswer> {
	return new Promise((resolve, reject) => {
		asked.on("upgrade", (answer, socket, first) => {
			// It closes after an error: `join` ends the page's side then.
			socket.on("error", () => {});
			resolve({ kind: "joined", answer, socket, first });
		});
		asked.on("response", (answer) => resolve({ kind: "refused", answer }));
		asked.on("error", reject);
		asked.on("close", () => reject(new Error("the Pi gave no answer")));
	});
}

/** Carries bytes both ways until either side closes, then closes the other. */
function join(client: Socket, remote: Socket): void {
	client.once("close", () => remote.destroy());
	// What the Pi sent last, such as why it closed, still reaches the page.
	remote.once("close", () => client.destroySoon());
	client.pipe(remote);
	remote.pipe(client);
}
