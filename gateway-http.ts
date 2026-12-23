// The HTTP side of a gateway: one request of the page passed on to the Pi, and its answer back.

import type { ClientRequest, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { type GatewayHeads, statusOf } from "./gateway-heads.ts";
import type { GatewayRemote } from "./gateway-remote.ts";

/** What a request goes on to the Pi with: its headers there, and the access token among them. */
export type Onward = { readonly headers: OutgoingHttpHeaders; readonly accessToken: string | undefined };

/**
 * Passes `request` on as `onward` says and its answer back in `response`. Rejects when the Pi gave none that can be
 * passed on, or its answer broke off: the caller ends the response.
 */
export async function passRequest(
	request: IncomingMessage,
	response: ServerResponse,
	onward: Onward,
	remote: GatewayRemote,
	heads: GatewayHeads,
): Promise<void> {
	const asked = remote.ask(request, onward.headers);
	// The page left, or the gateway closed. After a whole answer it does nothing: the connection stays for the next.
	response.once("close", () => asked.destroy());
	// The Pi may answer before it read the whole body: the rest is dropped, or the page's connection would stay stuck.
	asked.once("close", () => {
		request.unpipe(asked);
		request.resume();
	});
	const answered = answerTo(asked);
	request.pipe(asked);
	const answer = await answered;
	if (remote.turnedAway(answer, onward.accessToken)) return refuse(response, 503);
	const status = statusOf(answer);
	if (status === undefined) throw new Error(`the Pi answered with the status ${answer.statusCode}`);
	response.writeHead(status, heads.toPage(answer.headers));
	// An answer that starts with a wait (an event stream) is seen to have started.
	response.flushHeaders();
	await pipeline(answer, response);
}

/** Answers with `status` alone, and closes the connection: the request's body may be unread. */
export function refuse(response: ServerResponse, status: number): void {
	response.writeHead(status, { "cache-control": "no-store", connection: "close" }).end();
}

/**
 * The answer to `asked`; rejects when none comes. A promise, so that what passes it on runs in a promise too: what throws
 * in one of `node:http`'s listeners ends the whole Pi.
 */
function answerTo(asked: ClientRequest): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		asked.on("response", resolve);
		asked.on("error", reject);
		// Node closes a request answered by a protocol switch it didn't ask for (101), without an error.
		asked.on("close", () => reject(new Error("the Pi gave no answer")));
	});
}
