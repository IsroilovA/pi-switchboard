// The remote Pis at work on the server: a connection (`pi-connection.ts`) for each one kept, how each stands, and what the
// thing and the Mac app's switcher ask of them. It checks no caller: the thing admits owners, and the switcher's commands
// come over the owner's own socket.

import {
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type FacetHost,
	invalid,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	sleep,
	str,
	union,
	type Writable,
} from "@earendil-works/pi-roam/v1";
import { RemotePi, RemotePiId, type RemotePiStatus } from "./contract.ts";
import { RemotePiCredential } from "./credential.ts";
import { APP_PATIENCE_MS } from "./mac-app.ts";
import { messages } from "./messages.ts";
import { PiConnection, SignInNeeds, settledWithin, TELL_MS } from "./pi-connection.ts";
import { switchboardPlugin } from "./plugin.ts";
import { signOut } from "./remote-pi.ts";
import { type KeptPi, RemotePisStore } from "./store.ts";

/** The remote Pis at work (see the file's head). */
export const RemotePis = switchboardPlugin.local("remote-pis-work", {
	version: 1,
	params: {},
	members: {
		pis: arr(RemotePi),
		/** What signing in again to a Pi takes; `null` when it is not listed. */
		signInNeeds: method(obj({ pi: RemotePiId }), union([SignInNeeds, nul()])),
		/** Keeps what a sign-in handed over and connects: a new Pi, or a listed one again. Answers its id. */
		adopt: method(obj({ credential: RemotePiCredential }), RemotePiId),
		rename: method(obj({ pi: RemotePiId, name: str() })),
		/** Removes a Pi, then tells it; answers whether it could be told. */
		remove: method(obj({ pi: RemotePiId }), bool()),
		/** The Pis for the switcher as last known, at once; those not asked lately are asked again meanwhile. */
		list: method(obj({}), arr(RemotePi)),
		/** An address that opens a Pi once, at its gateway; `null` when it can't be opened now. */
		open: method(obj({ pi: RemotePiId }), union([str(), nul()])),
	},
});

/** How often each Pi is asked how it stands. */
const CHECK_EVERY_MS = 60_000;

/** The statuses found so far, by Pi. */
type Statuses = Readonly<Record<RemotePiId, RemotePiStatus>>;

/**
 * Serves `RemotePis` on `host`, untraced as the store is: sign-ins pass through its calls. `checkEveryMs`: the time
 * between two checks of a Pi (a test hands in a short one).
 */
export function serveRemotePis(host: FacetHost<PiRoamPrincipal>, checkEveryMs = CHECK_EVERY_MS): void {
	host.serve(
		RemotePis,
		(_params, self) => {
			const store = self.get(RemotePisStore, {});
			const statuses = self.writable<Statuses>({});
			const connections = new Connections(store, statuses);
			self.onLive(async (ctx) => {
				try {
					await store.sweep(ctx).catch((error: unknown) => {
						ctx.abortSignal?.throwIfAborted();
						reportError("switchboard: secrets no longer used stay in the vault for now", error, ctx);
					});
					for (;;) {
						// None waited for: a slow Pi holds up nobody else's check, and joins its own at the next round.
						for (const connection of connections.all()) void connection.check();
						await sleep(checkEveryMs, ctx);
					}
				} finally {
					// The references of this object are still good here: Chord waits for its routines before it lets them go.
					await connections.close();
				}
			});
			return {
				pis: self.derive([store.kept, statuses], ([kept, found]) => kept.map((each) => shown(each, found))),
				signInNeeds: async ({ pi }) => (await connections.of(pi)?.signInNeeds()) ?? null,
				adopt: ({ credential }) => connections.adopt(credential),
				rename: async (args, ctx) => {
					await store.rename(args, ctx);
					return null;
				},
				remove: ({ pi }) => connections.remove(pi),
				list: async () => {
					await connections.refresh();
					return store.kept.value.map((each) => shown(each, statuses.value));
				},
				open: async ({ pi }) => (await connections.of(pi)?.pass()) ?? null,
			};
		},
		{ untraced: true },
	);
}

/** An answer younger than this is not asked for again by the list. */
const FRESH_MS = 5_000;

/** How long the list waits for the Pis not known yet: well within the app's patience, with time left to answer. */
const LIST_WAIT_MS = APP_PATIENCE_MS / 3;

/**
 * The connections of the kept Pis, one each, made when first needed, for one life of the object. What it writes no caller
 * cancels: a sign-in is made on the other Pi by then, and a removal goes on to its end.
 */
class Connections {
	readonly #store: Reference<typeof RemotePisStore>;
	readonly #statuses: Writable<Statuses>;
	readonly #connections = new Map<RemotePiId, PiConnection>();
	#closed = false;

	constructor(store: Reference<typeof RemotePisStore>, statuses: Writable<Statuses>) {
		this.#store = store;
		this.#statuses = statuses;
	}

	/** Every kept Pi's connection; none after `close`. */
	all(): readonly PiConnection[] {
		return this.#store.kept.value.flatMap((kept) => this.#connectionOf(kept) ?? []);
	}

	/** A Pi's connection; `undefined` when it isn't kept, and after `close`. */
	of(pi: RemotePiId): PiConnection | undefined {
		const kept = this.#store.kept.value.find((each) => each.pi === pi);
		return kept === undefined ? undefined : this.#connectionOf(kept);
	}

	/**
	 * Asks the Pis not asked lately how they stand. Waits only for those not known yet, as long as the app has patience
	 * for: the app asks for the list each time it opens a Pi, and what is known is a minute old at most. A Pi that went or
	 * came back meanwhile shows at the next ask, and opening one that went fails and is tried again by the app.
	 */
	async refresh(): Promise<void> {
		const unknown: Promise<void>[] = [];
		for (const connection of this.all()) {
			if (Date.now() - connection.checkedAt <= FRESH_MS) continue;
			const checked = connection.check();
			if (connection.status === "checking") unknown.push(checked);
		}
		await settledWithin(Promise.all(unknown), LIST_WAIT_MS);
	}

	/** Keeps what a sign-in handed over; answers its Pi's id. */
	async adopt(credential: RemotePiCredential): Promise<RemotePiId> {
		if (credential.kind === "approved") {
			const connection = this.of(credential.pi);
			if (connection === undefined) throw notListed(credential.pi);
			await connection.approved(credential.grant);
			return credential.pi;
		}
		const { pi, origin, token, grant } = credential;
		try {
			if (pi !== null) {
				const connection = this.of(pi);
				if (connection === undefined) throw notListed(pi);
				await connection.signedIn(token, grant);
				return pi;
			}
			const kept = await this.#store.add({ name: hostOf(origin), origin, token, grant }, BACKGROUND_CONTEXT);
			void this.#connectionOf(kept)?.check();
			return kept.pi;
		} catch (error) {
			// Nobody keeps this sign-in: none is left on that Pi.
			void signOut(origin, { token, accessToken: grant?.accessToken }, AbortSignal.timeout(TELL_MS));
			throw error;
		}
	}

	/** Removes a Pi and tells it; answers whether it took its sign-in's end (`true` for a Pi removed before). */
	async remove(pi: RemotePiId): Promise<boolean> {
		const connection = this.of(pi);
		await connection?.remember();
		// Here before there: cut off after it, the Pi is gone from the list, never a row without a connection.
		await this.#store.remove({ pi }, BACKGROUND_CONTEXT);
		this.#connections.delete(pi);
		const { [pi]: _removed, ...others } = this.#statuses.value;
		this.#statuses.set(others);
		if (connection === undefined) return true;
		void connection.close();
		return connection.signOut();
	}

	/** Closes every connection; none is made after. */
	async close(): Promise<void> {
		this.#closed = true;
		await Promise.all([...this.#connections.values()].map((connection) => connection.close()));
	}

	#connectionOf(kept: KeptPi): PiConnection | undefined {
		const { pi } = kept;
		const known = this.#connections.get(pi);
		// Nobody would close one made after the end: the next object makes its own.
		if (known !== undefined || this.#closed) return known;
		const store = this.#store;
		const connection = new PiConnection({
			kept,
			readSecret: () => store.secret({ pi }, BACKGROUND_CONTEXT),
			keepSecret: async (secret) => void (await store.keepSecret({ pi, secret }, BACKGROUND_CONTEXT)),
			keepPort: async (port) => void (await store.setPort({ pi, port }, BACKGROUND_CONTEXT)),
			statusChanged: (status) => this.#statuses.set({ ...this.#statuses.value, [pi]: status }),
			failed: (what, error) => reportError(`switchboard: ${what}`, error, BACKGROUND_CONTEXT),
		});
		this.#connections.set(pi, connection);
		return connection;
	}
}

/** A kept Pi as its owner sees it. */
function shown({ pi, name, origin }: KeptPi, statuses: Statuses): RemotePi {
	return { pi, name, address: hostOf(origin), status: statuses[pi] ?? "checking" };
}

/** The host of `origin`, with its port when it names one. */
function hostOf(origin: string): string {
	return new URL(origin).host;
}

/** The refusal of a sign-in for a Pi removed meanwhile. */
function notListed(pi: RemotePiId) {
	return invalid("args", `switchboard: no remote Pi ${pi} is listed`, { message: messages.message("notListed") });
}
