// The remote Pis' store on a real server with Pi's vault: the list, each Pi's secret under the seeded thing, and what a
// stop between two writes leaves.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { Secrets, valueUnavailable } from "@earendil-works/pi-roam/v1/server/secrets";
import { refused } from "@earendil-works/pi-roam/v1/testing";
import { REMOTE_PIS_MAX, RemotePisKind } from "../contract.ts";
import { RemotePisStore } from "../store.ts";
import { type SwitchboardServer, switchboardServer, workFacet } from "./support/switchboard-server.ts";

let switchboard: SwitchboardServer;
beforeEach(async () => {
	switchboard = await switchboardServer(context, { facet: workFacet() });
});
afterEach(() => switchboard.close());

/** A Pi to add. Nothing listens at its origin. */
const HOME = { name: "Home", origin: "https://home.invalid", token: "ann.sign-in-token", grant: null };

/** Runs `work` with the store, as server code. */
function withStore<T>(
	work: (store: Reference<typeof RemotePisStore>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return switchboard.server.host.root(async (ctx) => work(await ctx.get(RemotePisStore, {}), ctx), context);
}

/** The thing the secrets are bound to. */
async function seeded(ctx: Ctx<PiRoamPrincipal>) {
	return (await ctx.get(OneThing, { kind: RemotePisKind.name })).thing.value;
}

describe("the list", () => {
	it("keeps the Pis in the order added over a restart, each with its secret", async () => {
		const [home, work] = await withStore(async (store, ctx) => {
			const added = [await store.add(HOME, ctx), await store.add({ ...HOME, name: "Work", token: "ann.2" }, ctx)];
			await store.rename({ pi: added[1]!.pi, name: "Office" }, ctx);
			await store.setPort({ pi: added[1]!.pi, port: 4321 }, ctx);
			return added;
		});
		await switchboard.restart();
		await withStore(async (store, ctx) => {
			assert.deepEqual(store.kept.value, [home, { ...work, name: "Office", port: 4321 }]);
			assert.equal((await store.secret({ pi: home!.pi }, ctx))?.token, HOME.token);
			assert.equal((await store.secret({ pi: work!.pi }, ctx))?.token, "ann.2");
		});
	});

	it("takes no more than it may hold", async () => {
		await withStore(async (store, ctx) => {
			for (let added = 0; added < REMOTE_PIS_MAX; added++) await store.add(HOME, ctx);
			await refused(store.add(HOME, ctx), "invalid", "tooMany");
			assert.equal(store.kept.value.length, REMOTE_PIS_MAX);
		});
	});

	it("forgets a removed Pi: every write on it does nothing", async () => {
		await withStore(async (store, ctx) => {
			const { pi } = await store.add(HOME, ctx);
			const secret = (await store.secret({ pi }, ctx))!;
			await store.remove({ pi }, ctx);
			await store.keepSecret({ pi, secret }, ctx);
			await store.rename({ pi, name: "Back" }, ctx);
			await store.setPort({ pi, port: 1 }, ctx);
			await store.remove({ pi }, ctx);
			assert.deepEqual(store.kept.value, []);
			assert.equal(await store.secret({ pi }, ctx), null);
		});
	});
});

describe("the secrets", () => {
	it("are nowhere in the clear", async () => {
		await withStore((store, ctx) => store.add(HOME, ctx));
		const { dataDir } = switchboard.server;
		const files = (await readdir(dataDir, { recursive: true, withFileTypes: true })).filter((each) => each.isFile());
		const contents = await Promise.all(files.map(({ parentPath, name }) => readFile(join(parentPath, name))));
		assert.ok(
			contents.some((each) => each.includes(HOME.origin)),
			"the list is in one of the files read",
		);
		assert.ok(!contents.some((each) => each.includes(HOME.token)));
	});

	it("are replaced, one that can't be read any more too", async () => {
		await withStore(async (store, ctx) => {
			const { pi } = await store.add(HOME, ctx);
			const first = (await store.secret({ pi }, ctx))!;
			await store.keepSecret({ pi, secret: { ...first, token: "ann.2" } }, ctx);
			assert.deepEqual(await store.secret({ pi }, ctx), { ...first, token: "ann.2" });

			await (await ctx.get(Secrets, {})).keepOnly({ thing: await seeded(ctx) }, ctx);
			assert.equal(await store.secret({ pi }, ctx), null);
			await store.keepSecret({ pi, secret: first }, ctx);
			assert.deepEqual(await store.secret({ pi }, ctx), first);
		});
	});

	it("no Pi names are swept away, and no others", async () => {
		await withStore(async (store, ctx) => {
			const { pi } = await store.add(HOME, ctx);
			const secrets = await ctx.get(Secrets, {});
			const thing = await seeded(ctx);
			const token = await secrets.put({ thing, value: new Uint8Array([1]) }, ctx);
			// One added at the same moment is no leftover.
			const [added] = await Promise.all([store.add(HOME, ctx), store.sweep(ctx)]);
			await assert.rejects(secrets.get({ thing, token }, ctx), valueUnavailable);
			assert.notEqual(await store.secret({ pi }, ctx), null);
			assert.notEqual(await store.secret({ pi: added.pi }, ctx), null);
		});
	});
});
