// A server that answers each path with what a test says: for the answers no honest Pi or Cloudflare gives (`StandInPi`
// is the honest one).

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** What a path is answered with: 200 and no headers unless said, `value` as JSON. */
export type Answer = {
	readonly status?: number;
	readonly headers?: Readonly<Record<string, string>>;
	readonly value?: unknown;
};

export class StandInServer {
	/** The answers by path; any other path is answered 404. */
	readonly answers = new Map<string, Answer>();
	/** The paths asked, oldest first. */
	readonly asked: string[] = [];
	readonly #server = createServer((request, response) => {
		this.asked.push(request.url!);
		const { status = 200, headers = {}, value = null } = this.answers.get(request.url!) ?? { status: 404 };
		request.resume().once("end", () => response.writeHead(status, headers).end(JSON.stringify(value)));
	});

	/** Starts one. */
	static async start(): Promise<StandInServer> {
		const started = new StandInServer();
		await new Promise<void>((resolve) => started.#server.listen(0, "127.0.0.1", resolve));
		return started;
	}

	get origin(): string {
		return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
	}

	async stop(): Promise<void> {
		this.#server.closeAllConnections();
		await new Promise((resolve) => this.#server.close(resolve));
	}
}
