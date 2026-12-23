// The whole server facet as people meet it: an owner's page adds a remote Pi through Auth, opens it as the Mac app does,
// signs in again, renames and removes it, over a reload of the plugin and a restart; and everyone else is refused.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { OneThing, ServerCommands } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { owner, person, refused, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { LINK_METHOD, type RemotePiId, RemotePisKind } from "../contract.ts";
import { eventually } from "./support/eventually.ts";
import { approveInBrowser, StandInPi } from "./support/stand-in-pi.ts";
import { type SwitchboardServer, switchboardServer } from "./support/switchboard-server.ts";

type Person = Extract<PiRoamPrincipal, { kind: "person" }>;

let pi: StandInPi;
let switchboard: SwitchboardServer;

beforeEach(async () => {
	pi = await StandInPi.start();
	try {
		switchboard = await switchboardServer(context);
	} catch (error) {
		// `afterEach` doesn't run then.
		await pi.down();
		throw error;
	}
});
afterEach(async () => {
	try {
		await switchboard.close();
	} finally {
		await pi.down();
	}
});

describe("an owner", () => {
	it("adds a Pi by its link, opens it as the app does and removes it", async () => {
		const page = await pageOf(await machineOwner());
		const id = await page.signIn(pi.signInLink());
		assert.deepEqual(await page.standing(id, "online"), [
			{ pi: id, name: host(), address: host(), status: "online" },
		]);
		const [listed] = await list();
		assert.deepEqual(listed, { server: id, name: host(), status: "online", hostBridge: true });
		assert.equal(await openedPage(id), '"the page"');
		await page.manage.rename({ pi: id, name: "Office" }, context);
		await eventually("the new name", async () => (await list())[0]?.name === "Office");
		assert.equal(await page.manage.remove({ pi: id }, context), true);
		assert.deepEqual(await list(), []);
		assert.equal(pi.signIns.size, 0);
	});

	it("approves at Cloudflare on the way, and the Pi opens through it", async () => {
		pi.front = "managedOAuth";
		const page = await pageOf(await machineOwner());
		const id = await page.signIn(pi.signInLink());
		await page.standing(id, "online");
		assert.equal(await openedPage(id), '"the page"');
	});

	it("joins by an invite under the name it offers", async () => {
		const page = await pageOf(await machineOwner());
		await page.standing(await page.signIn(pi.inviteLink("Ann")), "online");
		const redeemed = pi.asked.filter(({ path }) => path === "/_pi-roam/invite/").map(({ body }) => JSON.parse(body));
		assert.equal(redeemed.at(-1).name, "Ann");
	});

	it("signs in to a listed Pi again in its own row", async () => {
		const page = await pageOf(await machineOwner());
		const id = await page.signIn(pi.signInLink());
		await page.standing(id, "online");
		pi.signIns.clear();
		await eventually("the sign-in's end seen", async () => {
			await list();
			return page.manage.pis.value?.[0]?.status === "signedOut";
		});
		assert.equal(await page.signIn(pi.signInLink(), id), id);
		assert.equal((await page.standing(id, "online"))?.length, 1);
	});

	it("keeps the Pi over a reload of the plugin and a restart", async () => {
		const id = await (await pageOf(await machineOwner())).signIn(pi.signInLink());
		for (const again of [switchboard.reload, switchboard.restart]) {
			await again();
			await eventually("the Pi online again", async () => (await list())[0]?.status === "online");
			assert.equal(await openedPage(id), '"the page"');
		}
	});

	it("never sees a sign-in, a token or a pass in what the page gets", async () => {
		pi.front = "managedOAuth";
		const page = await pageOf(await machineOwner());
		await page.standing(await page.signIn(pi.signInLink()), "online");
		const shown = JSON.stringify(page.manage.pis.value);
		for (const secret of [...pi.signIns, ...pi.accessTokens]) assert.ok(!shown.includes(secret));
	});
});

describe("anyone else", () => {
	it("is refused, an Admin who is no owner too, and changes nothing", async () => {
		const mine = await pageOf(await machineOwner());
		const id = await mine.signIn(pi.signInLink());
		const { server } = switchboard;
		const root = (await thingsStore(server.host, context)).pi;
		const { manage } = await pageOf(await person(server, { name: "Kim", in: [root], role: "admin" }, context));
		await refused(manage.startSignIn({ method: LINK_METHOD }, context), "forbidden", "ownerOnly");
		await refused(manage.rename({ pi: id, name: "Mine" }, context), "forbidden", "ownerOnly");
		await refused(manage.remove({ pi: id }, context), "forbidden", "ownerOnly");
		assert.equal((await list())[0]?.name, host());
	});

	it("sees no list below Admin", async () => {
		const { server } = switchboard;
		const root = (await thingsStore(server.host, context)).pi;
		const editor = await person(server, { name: "Sam", in: [root], role: "editor" }, context);
		await assert.rejects(pageOf(editor));
	});
});

const host = () => new URL(pi.origin).host;

const machineOwner = () => owner(switchboard.server, context) as Promise<Person>;

/** `who`'s page with the thing open: its Manage, a sign-in from start to end, and a wait for how a Pi stands. */
async function pageOf(who: Person) {
	const { server } = switchboard;
	const one = await server.host.get(OneThing, { kind: RemotePisKind.name }, context);
	const thing = await until(one.thing, (id) => id !== "", within("the remote Pis", context));
	const { pi: workspace } = await thingsStore(server.host, context);
	const client = await server.client(who, context);
	const params = { workspace, thing: thing as never };
	const manage = withTicks(await client.get(RemotePisKind.contract, params, context), "manage");
	if (manage === undefined) throw new Error(`${who.name} doesn't hold Manage`);
	const signIns = await server.host.get(CredentialSignIns, { person: who.person }, context);
	return {
		manage,
		signIn: async (link: string, listed?: RemotePiId): Promise<RemotePiId> => {
			const start = listed === undefined ? { method: LINK_METHOD } : { method: LINK_METHOD, pi: listed };
			const attempt = await manage.startSignIn(start, context);
			await answered(signIns, link);
			return manage.signIn({ attempt }, context);
		},
		standing: (id: RemotePiId, status: string) =>
			until(
				manage.pis,
				(pis) => pis.some((each) => each.pi === id && each.status === status),
				within(`the Pi ${status}`, context),
			),
	};
}

/** Answers the running sign-in: the link, an empty name, and the approval at Cloudflare. */
async function answered(signIns: Reference<typeof CredentialSignIns>, link: string): Promise<void> {
	const seen = new Set<string>();
	await eventually("the sign-in's end", async () => {
		const { value: attempt } = signIns.attempt;
		if (attempt === null || attempt === undefined) return false;
		if (attempt.status === "ended") throw new Error(`the sign-in failed: ${JSON.stringify(attempt.failure)}`);
		if (attempt.status === "done") return true;
		for (const notice of attempt.notices) {
			if (notice.type !== "auth_url" || seen.has(notice.url)) continue;
			seen.add(notice.url);
			await approveInBrowser(notice.url);
		}
		const { prompt } = attempt;
		if (prompt === null || seen.has(prompt.prompt)) return false;
		seen.add(prompt.prompt);
		await signIns.answer({ prompt: prompt.prompt, value: prompt.type === "secret" ? link : "" }, context);
		return false;
	});
}

/** Runs the server's command `name`, as the Mac app does over the owner's socket. */
async function command(name: string, args?: { readonly [key: string]: string }): Promise<unknown> {
	const commands = await switchboard.server.host.registry(ServerCommands, context);
	const found = commands.value.get(name);
	if (found === undefined) throw new Error(`no command ${name}`);
	return found.run(context, args);
}

type Listed = { readonly server: string; readonly name: string; readonly status: string; readonly hostBridge: boolean };

/** The Pis as the app's switcher lists them. */
async function list(): Promise<readonly Listed[]> {
	return ((await command("radius-pis")) as { readonly pis: readonly Listed[] }).pis;
}

/** The page of a Pi, opened as the app does: a pass exchanged for the cookie, and the page asked with it. */
async function openedPage(id: RemotePiId): Promise<string> {
	const { url } = (await command("radius-open", { server: id, path: "/" })) as { readonly url: string };
	const cookie = (await fetch(url)).headers.get("set-cookie")!.split(";")[0]!;
	return (await fetch(new URL("/", url), { headers: { cookie } })).text();
}
