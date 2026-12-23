// The remote Pis' store (`aisroilov.switchboard.store`): the list in one document, each Pi's secret in Pi's vault under
// the seeded thing. Server only; it checks no caller. Its one writer is `remote-pis.ts`.
//
// A secret is written before the row that names it and deleted after the row let go of it, so a row never names a missing
// one. What a stop in between leaves in the vault, `sweep` deletes at the next start.

import {
	arr,
	type Context,
	type FacetHost,
	int,
	invalid,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	reportError,
	type Static,
	str,
	type ThingId,
	union,
	until,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { REMOTE_PIS_MAX, RemotePiId, RemotePisKind } from "./contract.ts";
import { AccessGrant, newGatewayKey, RemotePiSecret, secretOf, vaultBytesOf } from "./credential.ts";
import { messages } from "./messages.ts";
import { switchboardPlugin } from "./plugin.ts";

/** A remote Pi as kept, without its secret: `port`, its gateway's last one (`null`: none opened yet). */
export const KeptPi = obj({ pi: RemotePiId, name: str(), origin: str(), port: union([int(), nul()]) });

/** A remote Pi as kept (see `KeptPi`). */
export type KeptPi = Static<typeof KeptPi>;

/** The remote Pis kept and their writes. Every write on a Pi no longer kept does nothing. */
export const RemotePisStore = switchboardPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** The remote Pis, in the order added. */
		kept: arr(KeptPi),
		/** Keeps a new Pi, its secret first; answers it. Refused past `REMOTE_PIS_MAX`. */
		add: method(obj({ name: str(), origin: str(), token: str(), grant: union([AccessGrant, nul()]) }), KeptPi),
		/** A Pi's secret; `null` when the vault can't read it here (a restored Pi without its key). */
		secret: method(obj({ pi: RemotePiId }), union([RemotePiSecret, nul()])),
		/** Replaces a Pi's secret, one that can't be read too. */
		keepSecret: method(obj({ pi: RemotePiId, secret: RemotePiSecret })),
		rename: method(obj({ pi: RemotePiId, name: str() })),
		setPort: method(obj({ pi: RemotePiId, port: int() })),
		/** Forgets a Pi and its secret. */
		remove: method(obj({ pi: RemotePiId })),
		/** Deletes the vault's secrets no kept Pi names (a stop between two writes left them). */
		sweep: method(),
	},
});

/** A remote Pi as stored: `secret` is the vault's token of its secret, which tells nothing of it. */
const StoredPi = obj({ pi: RemotePiId, name: str(), origin: str(), port: union([int(), nul()]), secret: str() });

/** A remote Pi as stored (see `StoredPi`). */
type StoredPi = Static<typeof StoredPi>;

/** The remote Pis, in the order added. */
const RemotePisDocument = switchboardPlugin.document("remote-pis", {
	schema: obj({ pis: arr(StoredPi) }),
	version: 1,
	persist: true,
	// One small value: a checkpoint each time keeps it a single row.
	checkpointWhen: () => true,
	initial: () => ({ pis: [] }),
});

/** Serves `RemotePisStore` on `host`, untraced as `Secrets` is: secrets pass through its calls. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		RemotePisStore,
		(_params, self) => {
			const stored = self.document(RemotePisDocument);
			const secrets = self.get(Secrets, {});
			const seeded = self.get(OneThing, { kind: RemotePisKind.name });
			const vault = self.get(OneThing, { kind: FileVaultKind.name });
			/** The vault's tokens of the secrets reported to be in a shape not known here. */
			const unknownShapes = new Set<string>();
			const storedPi = (pi: RemotePiId) => stored.value.pis.find((each) => each.pi === pi);
			/** The thing the secrets are bound to, once it and the vault are seeded (a new Pi's first moments). */
			const thingOf = async (context: Context): Promise<ThingId> => {
				await until(vault.thing, (thing) => thing !== "", context);
				await until(seeded.thing, (thing) => thing !== "", context);
				return seeded.thing.value;
			};
			/** Applies `change` to a Pi's row; nothing when it is no longer kept. */
			const changePi = async (pi: RemotePiId, change: (row: StoredPi) => void, context: Context): Promise<void> => {
				await stored.change((draft) => {
					const row = draft.pis.find((each) => each.pi === pi);
					if (row !== undefined) change(row);
				}, context);
			};
			const put = async (secret: RemotePiSecret, context: Context): Promise<string> => {
				const value = vaultBytesOf(secret);
				try {
					return await secrets.put({ thing: await thingOf(context), value }, context);
				} finally {
					value.fill(0);
				}
			};
			/** Deletes the secret no row names any more; one that stays for now is the next sweep's. */
			const discard = async (token: string, context: Context): Promise<void> => {
				try {
					await secrets.remove({ thing: await thingOf(context), token }, context);
				} catch (error) {
					reportError("switchboard: a secret no longer used stays in the vault for now", error, context);
				}
			};
			// What reads or writes the vault and the list together runs one at a time: a sweep never takes a secret whose row
			// is about to be written, and a read never misses one being replaced.
			let tail: Promise<unknown> = Promise.resolve();
			const inLine = <T>(work: () => Promise<T>): Promise<T> => {
				const run = tail.then(work);
				tail = run.catch(() => {});
				return run;
			};
			return {
				kept: self.derive([stored], ([{ pis }]) => pis.map(keptOf)),
				add: ({ name, origin, token, grant }, ctx) =>
					inLine(async () => {
						if (stored.value.pis.length >= REMOTE_PIS_MAX) {
							throw invalid("args", `switchboard: at most ${REMOTE_PIS_MAX} remote Pis`, {
								message: messages.message("tooMany"),
							});
						}
						// The id is made here.
						const pi = uuidv7() as RemotePiId;
						const secret = await put({ token, grant, key: newGatewayKey() }, ctx);
						const added = { pi, name, origin, port: null, secret };
						await stored.change((draft) => void draft.pis.push(added), ctx);
						return keptOf(added);
					}),
				secret: ({ pi }, ctx) =>
					inLine(async () => {
						const row = storedPi(pi);
						if (row === undefined) return null;
						try {
							const request = { thing: await thingOf(ctx), token: row.secret };
							const secret = await withSecret(secrets, request, secretOf, ctx);
							// It is read again at every check: said once.
							if (secret === undefined && !unknownShapes.has(row.secret)) {
								unknownShapes.add(row.secret);
								const why = new Error("the vault holds it in a shape this version doesn't know");
								reportError("switchboard: a remote Pi counts as signed out", why, ctx);
							}
							return secret ?? null;
						} catch (error) {
							if (valueUnavailable(error)) return null;
							throw error;
						}
					}),
				keepSecret: ({ pi, secret }, ctx) =>
					inLine(async () => {
						if (storedPi(pi) === undefined) return null;
						// Always under a new token: one that can't be read may not be replaced in place.
						const token = await put(secret, ctx);
						// The new one itself when the Pi was removed meanwhile.
						let unused = token;
						await changePi(
							pi,
							(row) => {
								unused = row.secret;
								row.secret = token;
							},
							ctx,
						);
						await discard(unused, ctx);
						return null;
					}),
				rename: async ({ pi, name }, ctx) => {
					await changePi(
						pi,
						(row) => {
							row.name = name;
						},
						ctx,
					);
					return null;
				},
				setPort: async ({ pi, port }, ctx) => {
					await changePi(
						pi,
						(row) => {
							row.port = port;
						},
						ctx,
					);
					return null;
				},
				remove: async ({ pi }, ctx) => {
					let secret: string | undefined;
					await stored.change((draft) => {
						secret = draft.pis.find((each) => each.pi === pi)?.secret;
						draft.pis = draft.pis.filter((each) => each.pi !== pi);
					}, ctx);
					if (secret !== undefined) await discard(secret, ctx);
					return null;
				},
				sweep: (ctx) =>
					inLine(async () => {
						const thing = await thingOf(ctx);
						await secrets.keepOnly({ thing, tokens: stored.value.pis.map(({ secret }) => secret) }, ctx);
						return null;
					}),
			};
		},
		{ untraced: true },
	);
}

/** A stored Pi without its secret's token: that stays in the store. */
function keptOf({ pi, name, origin, port }: StoredPi): KeptPi {
	return { pi, name, origin, port };
}
