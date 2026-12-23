// The remote Pis at work on a real server, the Pis themselves stand-ins: what a sign-in hands over is kept and connected,
// a removal is told, and all of it goes on over a reload and a restart.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { refused } from "@earendil-works/pi-roam/v1/testing";
import { type RemotePi, type RemotePiId, RemotePisKind } from "../contract.ts";
import type { AccessGrant } from "../credential.ts";
import { RemotePis } from "../remote-pis.ts";
import { RemotePisStore } from "../store.ts";
import { eventually } from "./support/eventually.ts";
import { StandInPi } from "./support/stand-in-pi.ts";
import { type SwitchboardServer, switchboardServer, workFacet } from "./support/switchboard-server.ts";

/** Often enough to wait for in a test. */
const CHECK_EVERY_MS = 100;
const SIGNED_IN = "/_pi-roam/signed-in";
const SIGN_OUT = "/_pi-roam/sign-out";
const TOKENS = "/oauth/token";

let pi: StandInPi;
let switchboard: SwitchboardServer;
/** What lets go of the answers held. */
const holds: (() => void)[] = [];

beforeEach(async () => {
	pi = await StandInPi.start();
	try {
		switchboard = await switchboardServer(context, { facet: workFacet(CHECK_EVERY_MS) });
	} catch (error) {
		// `afterEach` doesn't run then.
		await pi.down();
		throw error;
	}
});

afterEach(async () => {
	// A case that failed may have left some.
	for (const release of holds.splice(0)) release();
	try {
		await switchboard.close();
	} finally {
		await pi.down();
	}
});

describe("adopting a sign-in", () => {
	it("lists a new Pi under its host and connects it", async () => {
		const id = await adopt("ann.1");
		assert.deepEqual(await online(id), { pi: id, name: hostOf(pi), address: hostOf(pi), status: "online" });
		await work((remotePis, ctx) => remotePis.rename({ pi: id, name: "Home" }, ctx));
		assert.equal((await row(id))?.name, "Home");
		assert.match((await work((remotePis, ctx) => remotePis.open({ pi: id }, ctx))) ?? "", /^http:\/\/127\.0\.0\.1:/);
	});

	it("lists an address again for another sign-in there", async () => {
		const first = await adopt("ann.1");
		const second = await adopt("bob.1");
		assert.notEqual(first, second);
		await online(first);
		await online(second);
	});

	it("signs a listed Pi in again, one whose secret is lost too", async () => {
		const id = await adopt("ann.1");
		await online(id);
		await loseSecrets();
		await switchboard.reload();
		await eventually("signed out", async () => (await row(id))?.status === "signedOut");
		assert.equal((await work((remotePis, ctx) => remotePis.signInNeeds({ pi: id }, ctx)))?.needs, "link");
		assert.equal(await adopt("ann.2", { pi: id }), id);
		await online(id);
		assert.equal((await list()).length, 1);
	});

	it("leaves no sign-in on a Pi removed meanwhile", async () => {
		const id = await adopt("ann.1");
		await remove(id);
		await refused(adopt("ann.2", { pi: id }), "invalid", "notListed");
		await eventually("the end of the sign-in", () => !pi.signIns.has("ann.2"));
		assert.equal(await work((remotePis, ctx) => remotePis.signInNeeds({ pi: id }, ctx)), null);
	});
});

describe("removing a Pi", () => {
	it("forgets it, closes its gateway and says whether it was told", async () => {
		const first = await adopt("ann.1");
		const second = await adopt("ann.2");
		await online(first);
		await online(second);
		const address = (await work((remotePis, ctx) => remotePis.open({ pi: first }, ctx)))!;
		assert.equal(await remove(first), true);
		assert.ok(!pi.signIns.has("ann.1"));
		await eventually("the closed gateway", () =>
			fetch(address).then(
				() => false,
				() => true,
			),
		);
		await pi.down();
		assert.equal(await remove(second), false);
		assert.deepEqual(await list(), []);
		assert.equal(await work((remotePis, ctx) => remotePis.open({ pi: first }, ctx)), null);
		assert.equal(await remove(first), true);
	});

	it("goes on to its end when its caller goes away, the list first", async () => {
		const id = await adopt("ann.1");
		await online(id);
		const release = held(SIGN_OUT);
		const caller = withCancel(context);
		const removing = work((remotePis, ctx) => remotePis.remove({ pi: id }, ctx), caller.context);
		const gone = assert.rejects(removing);
		await eventually("the Pi being told", () => pi.asked.some(({ path }) => path === SIGN_OUT));
		assert.deepEqual(await list(), []);
		caller.cancel();
		await gone;
		release();
		await eventually("the end of the sign-in", () => !pi.signIns.has("ann.1"));
	});
});

describe("the checks", () => {
	it("go on by themselves, a slow Pi holding up nobody else's", async () => {
		const slow = await StandInPi.start();
		try {
			const id = await adopt("ann.1");
			const other = await adopt("ann.1", { at: slow });
			await online(id);
			await online(other);
			const release = held(SIGNED_IN, slow);
			await pi.down();
			await eventually("offline", async () => (await row(id))?.status === "offline");
			await pi.up();
			await online(id);
			release();
		} finally {
			await slow.down();
		}
	});

	it("don't hold up the list once the Pi is known", async (t) => {
		await online(await adopt("ann.1"));
		held(SIGNED_IN);
		// Long enough ago for the list to ask again.
		const now = Date.now();
		t.mock.method(Date, "now", () => now + 10_000);
		const answered = work((remotePis, ctx) => remotePis.list({}, ctx));
		assert.equal((await answered)[0]?.status, "online");
	});

	it("are waited for by the list only a moment", async () => {
		const id = await adopt("ann.1");
		held(SIGNED_IN);
		await switchboard.reload();
		const asked = Date.now();
		const [listed] = await work((remotePis, ctx) => remotePis.list({}, ctx));
		assert.ok(Date.now() - asked < 4_000, "within the 5 s the app waits");
		assert.deepEqual(listed, { pi: id, name: hostOf(pi), address: hostOf(pi), status: "checking" });
	});
});

describe("a new start", () => {
	it("opens every Pi at the port it had, after a reload and a restart", async () => {
		const id = await adopt("ann.1");
		await online(id);
		const port = await portOf(id);
		await switchboard.reload();
		await online(id);
		assert.equal(await portOf(id), port);
		await switchboard.restart();
		await online(id);
		assert.equal(await portOf(id), port);
	});

	it("has the grant a renewal brought while the plugin reloaded", async () => {
		pi.front = "managedOAuth";
		pi.accessTokens.add("access-1");
		const grant: AccessGrant = {
			accessToken: "access-1",
			refreshToken: "refresh-1",
			renewAt: Date.now() + 480_000,
			expiresAt: Date.now() + 600_000,
			clientId: "client",
			tokenEndpoint: pi.origin + TOKENS,
			resource: pi.origin,
		};
		const id = await adopt("ann.1", { grant });
		await online(id);
		const release = held(TOKENS);
		pi.endAccess();
		await eventually("the renewal", () => pi.asked.some(({ path }) => path === TOKENS));
		await switchboard.reload();
		release();
		const saved = () =>
			switchboard.server.host.root(
				async (ctx) => (await (await ctx.get(RemotePisStore, {})).secret({ pi: id }, ctx))?.grant,
				context,
			);
		await eventually("the renewed grant", async () => (await saved())?.refreshToken !== "refresh-1");
		assert.ok(pi.accessTokens.has((await saved())!.accessToken));
		// The new code's own check goes on with it.
		const asked = pi.asked.length;
		await eventually("the next check", () => pi.asked.length > asked);
		await online(id);
		assert.deepEqual([...pi.refreshes], [["refresh-1", 1]]);
	});
});

/** Runs `use` with the remote Pis, as server code under `caller`. */
function work<T>(
	use: (remotePis: Reference<typeof RemotePis>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	caller = context,
): Promise<T> {
	return switchboard.server.host.root(async (ctx) => use(await ctx.get(RemotePis, {}), ctx), caller);
}

/** Adopts sign-in `token` of the Pi `at`, for a new Pi or the listed `listed.pi`; the id. */
function adopt(
	token: string,
	listed: { readonly pi?: RemotePiId; readonly at?: StandInPi; readonly grant?: AccessGrant } = {},
): Promise<RemotePiId> {
	const { pi: id = null, at = pi, grant = null } = listed;
	at.signIns.add(token);
	const credential = { kind: "signedIn" as const, pi: id, origin: at.origin, token, grant };
	return work((remotePis, ctx) => remotePis.adopt({ credential }, ctx));
}

function remove(id: RemotePiId): Promise<boolean> {
	return work((remotePis, ctx) => remotePis.remove({ pi: id }, ctx));
}

/** The Pis as the settings page follows them: nothing is asked. */
function list(): Promise<readonly RemotePi[]> {
	return work(async (remotePis) => remotePis.pis.value);
}

async function row(id: RemotePiId): Promise<RemotePi | undefined> {
	return (await list()).find((each) => each.pi === id);
}

/** Waits until a Pi is online; its row. */
function online(id: RemotePiId): Promise<RemotePi> {
	return eventually("online", async () => {
		const found = await row(id);
		return found?.status === "online" && found;
	});
}

async function portOf(id: RemotePiId): Promise<string> {
	return new URL((await work((remotePis, ctx) => remotePis.open({ pi: id }, ctx)))!).port;
}

/** Deletes the secrets in the vault, as when they can't be read on this computer. */
async function loseSecrets(): Promise<void> {
	await switchboard.server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: RemotePisKind.name });
		await (await ctx.get(Secrets, {})).keepOnly({ thing: thing.value }, ctx);
	}, context);
}

/** Holds the answers of the stand-in `at` at `path`; answers what lets them go. */
function held(path: string, at = pi): () => void {
	const { promise, resolve } = Promise.withResolvers<void>();
	at.holds.set(path, promise);
	holds.push(resolve);
	return resolve;
}

function hostOf({ origin }: StandInPi): string {
	return new URL(origin).host;
}
