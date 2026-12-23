// A real Pi Roam server running this plugin, for the tests: `testServer` on a copy of the plugin (`plugin-copy.ts`).

import { rmSync } from "node:fs";
import { appendFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/pi-roam/v1";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { pluginCopy, ROOT } from "./plugin-copy.ts";

/** A running server with the plugin. */
export type SwitchboardServer = {
	/** The server; another one after a `restart`. */
	readonly server: TestServer;
	/** Applies the plugin as after an edit: its objects start again. */
	reload(): Promise<void>;
	/** Stops the server and starts it again on the same data. */
	restart(): Promise<void>;
	/** Stops the server and deletes every folder it used. */
	close(): Promise<void>;
};

/** What the server runs when not all of it: `facet`, the source of another `server.ts`; `builtIns`, by folder. */
export type SwitchboardServerOptions = { readonly facet?: string; readonly builtIns?: readonly string[] };

/** A `server.ts` with the kept Pis and their connections alone, each checked every `checkEveryMs`. */
export function workFacet(checkEveryMs = 60_000): string {
	return `
		import { defineFacet } from "@earendil-works/pi-roam/v1";
		import { thingServer } from "@earendil-works/pi-roam/v1/server";
		import { RemotePisKind } from "./contract.ts";
		import { serveRemotePis } from "./remote-pis.ts";
		import { serveStore } from "./store.ts";
		export default defineFacet((host) => {
			serveStore(host);
			serveRemotePis(host, ${checkEveryMs});
			// The thing the store binds its secrets to: seeded, and never held here.
			thingServer(host, RemotePisKind, { implement: () => { throw new Error("not served here"); } });
		});
	`;
}

/** The built-in plugins the plugin's server facet uses, and the one they contribute to. More make a start slower. */
const BUILT_INS = ["auth", "backup", "secrets"];

/** The folders of every server so far. */
const used: string[] = [];

// A stopped server may still write its compile cache, bringing a deleted folder back: all are deleted again at the end.
process.once("exit", () => {
	for (const folder of used) rmSync(folder, { recursive: true, force: true });
});

/** Starts one. */
export async function switchboardServer(
	context: Context,
	{ facet, builtIns = BUILT_INS }: SwitchboardServerOptions = {},
): Promise<SwitchboardServer> {
	const folder = await mkdtemp(join(tmpdir(), "switchboard-"));
	const remove = () => rm(folder, { recursive: true, force: true });
	used.push(folder);
	try {
		const copy = await pluginCopy(folder);
		const facetFile = join(copy, "server.ts");
		if (facet !== undefined) await writeFile(facetFile, facet);
		const plugins = await readdir(join(ROOT, "node_modules/@earendil-works/pi-roam/plugins"), {
			withFileTypes: true,
		});
		const leaveOut = plugins.filter((each) => each.isDirectory() && !builtIns.includes(each.name));
		let edits = 0;
		let server = await testServer(
			{ plugins: [copy], leaveOut: leaveOut.map(({ name }) => name), dataDir: join(folder, "data") },
			context,
		);
		return {
			get server() {
				return server;
			},
			reload: async () => {
				edits++;
				await appendFile(facetFile, `\nReflect.set(globalThis, "switchboardEdit", ${edits});\n`);
				const { record } = await server.apply(context);
				const hosts = record.steps.flatMap((step) => step.hosts);
				if (hosts.some((host) => host.kind !== "reloaded" || host.failed.length > 0)) {
					throw new Error(`the plugin's reload failed: ${JSON.stringify(hosts)}`);
				}
			},
			restart: async () => {
				server = await server.restart(context);
			},
			close: async () => {
				try {
					await server.close(context);
				} finally {
					await remove();
				}
			},
		};
	} catch (error) {
		await remove();
		throw error;
	}
}
