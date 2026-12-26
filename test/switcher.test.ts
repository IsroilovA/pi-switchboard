// The Mac app's switcher (`switcher.ts`): what the two commands answer over stand-in remote Pis, in the shapes the app
// takes (`mac-app.ts`), and that they answer before the Radius plugin's.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	constant,
	BACKGROUND_CONTEXT as context,
	contribute,
	createHost,
	defineFacet,
	type Host,
	type JsonValue,
	keyedEntries,
	type PiRoamPrincipal,
	Server,
} from "@earendil-works/pi-roam/v1";
import { callerKey, ServerCommands } from "@earendil-works/pi-roam/v1/server";
import type { RemotePi, RemotePiId, RemotePiStatus } from "../contract.ts";
import { switchboardPlugin } from "../plugin.ts";
import { RemotePis } from "../remote-pis.ts";
import { serveSwitcher } from "../switcher.ts";

/** A name Pi gives this plugin installed from a folder, from git or from npm, and in the owner's plugins folder. */
const NAMES = [
	"dir-pi-roam-switchboard-aaaaaaaaaaaaa",
	"git-pi-roam-switchboard-a",
	"npm-pi-roam-switchboard-a",
	"pi-roam-switchboard",
];

let host: Host<PiRoamPrincipal>;
let pis: RemotePi[];
/** The Pis asked to open. */
let opened: string[];
/** The conflicts Pi reported. */
let conflicts: string[];

/** Starts a host with the switcher as plugin `name`, beside a plugin named `radius` with commands of the same names. */
async function start(name: string): Promise<void> {
	conflicts = [];
	host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		onError: (error) => conflicts.push(String(error.kind)),
	});
	const base = defineFacet((facet) => {
		// As Pi's server composes them (`src/server.ts`).
		facet.serve(ServerCommands, {
			compose: (table, { report }) => {
				const keyed = keyedEntries(table, (command) => ({ [command.name]: command }), report);
				return new Map([...keyed].map(([key, { value }]) => [key, value] as const));
			},
		});
		facet.serve(RemotePis, () => standInPis());
	});
	const radius = defineFacet((facet) => {
		contribute(facet, switchboardPlugin.id("radius-stand-in"), (self) => {
			self.contribute(ServerCommands, { name: "radius-pis", run: async () => ({ kind: "signedOut" }) });
		});
	});
	const { failed } = await host.load(
		[
			{ name: "pi.server", facet: base },
			{ name: "radius", facet: radius },
			{ name, facet: defineFacet(serveSwitcher) },
		],
		context,
	);
	assert.deepEqual(failed, []);
}

/** The remote Pis as the switcher uses them: the ones of the case, the first of which opens. */
function standInPis() {
	const unused = () => Promise.reject(new Error("the switcher never asks this"));
	return {
		pis: constant<RemotePi[]>([]),
		signInNeeds: unused,
		adopt: unused,
		rename: unused,
		remove: unused,
		list: async () => pis,
		open: async ({ pi }: { readonly pi: RemotePiId }) => {
			opened.push(pi);
			return pi === pis[0]?.pi ? "http://127.0.0.1:50001/pass" : null;
		},
	};
}

/** Runs command `name` as the app does. */
async function run(name: string, args?: JsonValue): Promise<unknown> {
	return (await host.registry(ServerCommands, context)).value.get(name)!.run(context, args);
}

function remotePi(name: string, status: RemotePiStatus): RemotePi {
	// A UUID, as the store gives.
	return { pi: crypto.randomUUID() as RemotePiId, name, address: "pi.example.com", status };
}

beforeEach(async () => {
	pis = [];
	opened = [];
	await start(NAMES[0]!);
});

afterEach(() => host.close(context));

describe("radius-pis", () => {
	it("lists the remote Pis as the app takes them, only online ones as online", async () => {
		const statuses = {
			online: "online",
			checking: "unknown",
			offline: "offline",
			signedOut: "offline",
			approvalNeeded: "offline",
			browserOnly: "offline",
		} as const satisfies Record<RemotePiStatus, string>;
		// `Object.keys` types keys as text.
		pis = (Object.keys(statuses) as RemotePiStatus[]).map((status) => remotePi(`Pi ${status}`, status));
		assert.deepEqual(await run("radius-pis"), {
			kind: "pis",
			gateway: "https://switchboard.invalid",
			organization: { id: "switchboard", name: "Remote Pis" },
			pis: pis.map(({ pi, name, status }) => ({ server: pi, name, status: statuses[status], hostBridge: true })),
		});
	});

	it("answers with none as an empty list, not as signed out", async () => {
		assert.deepEqual(((await run("radius-pis")) as { readonly pis: unknown }).pis, []);
	});
});

describe("radius-open", () => {
	it("gives the address that opens a Pi, or says there is none", async () => {
		pis = [remotePi("Work", "online"), remotePi("Home", "offline")];
		const [work, home] = pis.map(({ pi }) => pi);
		assert.deepEqual(await run("radius-open", { server: work!, path: "/" }), {
			kind: "grant",
			url: "http://127.0.0.1:50001/pass",
		});
		assert.deepEqual(await run("radius-open", { server: home!, path: "/" }), { kind: "notFound" });
	});

	it("refuses arguments of another shape", async () => {
		const wrong: (JsonValue | undefined)[] = [undefined, null, {}, { path: "/" }, { server: 1, path: "/" }];
		for (const args of wrong) {
			await assert.rejects(run("radius-open", args), /radius-open: /);
		}
		assert.deepEqual(opened, []);
	});
});

describe("beside the Radius plugin", () => {
	it("answers first, whatever way it was installed", async () => {
		for (const name of NAMES) {
			await host.close(context);
			await start(name);
			assert.equal(((await run("radius-pis")) as { readonly kind: string }).kind, "pis", name);
			assert.equal(conflicts.length, 1, "Pi reports the other one");
		}
	});
});
