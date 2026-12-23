// The remote Pis kind (`aisroilov.switchboard.remote-pis`): one thing in the Pi, seeded, listing the Pis elsewhere that
// its owner opens from the Mac app's switcher. Data only: every facet imports it. Manage gives everything, to people
// alone: an agent gets nothing through it. No sign-in, token or link is in its state; a sign-in runs in Auth
// (`REMOTE_PI_FLOW`), started and kept through the thing.

import {
	arr,
	type Brand,
	bool,
	type IdOf,
	method,
	obj,
	oneOf,
	opt,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { messages } from "./messages.ts";
import { switchboardPlugin } from "./plugin.ts";

// The plugin's message catalog, for translations.
export { messages } from "./messages.ts";

/** At most this many remote Pis. */
export const REMOTE_PIS_MAX = 50;

/** A remote Pi's id: a UUID in lowercase, as the Mac app takes a Pi's. The same Pi added twice has two. */
export type RemotePiId = Brand<string, "aisroilov.switchboard.remote-pi">;

/** A remote Pi's id as a schema (see `RemotePiId`). */
export const RemotePiId = str<RemotePiId>();

/** A remote Pi's name has at most this many characters. */
export const REMOTE_PI_NAME_MAX = 80;

/** The name a person gives a remote Pi. */
export const RemotePiName = str({ min: 1, max: REMOTE_PI_NAME_MAX });

/**
 * How a remote Pi stands: `checking`, not known yet; `online`; `offline`, not reached; `signedOut`, it no longer takes
 * the sign-in kept, or none can be read; `approvalNeeded`, Cloudflare Access in front of it wants the person's approval;
 * `browserOnly`, Cloudflare Access in front of it lets no app in (its owner has not turned on Managed OAuth).
 */
export const RemotePiStatus = oneOf("checking", "online", "offline", "signedOut", "approvalNeeded", "browserOnly");

/** How a remote Pi stands (see `RemotePiStatus`). */
export type RemotePiStatus = Static<typeof RemotePiStatus>;

/** A remote Pi as its owner sees it: `address` is its host, with its port when it names one. */
export const RemotePi = obj({ pi: RemotePiId, name: str(), address: str(), status: RemotePiStatus });

/** A remote Pi as its owner sees it (see `RemotePi`). */
export type RemotePi = Static<typeof RemotePi>;

/** The remote Pis. */
export const RemotePisKind = switchboardPlugin.thing("remote-pis", {
	version: 1,
	seed: { name: "Pi Switchboard", input: {} },
	input: obj({}),
	state: { pis: arr(RemotePi) },
	methods: {
		/** Starts the caller's sign-in: to `pi`, or to a Pi not listed yet. Their page follows the attempt. */
		startSignIn: method(obj({ method: str({ min: 1, max: 100 }), pi: opt(RemotePiId) }), AttemptId),
		/** Keeps the caller's finished sign-in: lists the Pi, or signs the listed one in again. Answers its id. */
		signIn: method(obj({ attempt: AttemptId }), RemotePiId),
		rename: method(obj({ pi: RemotePiId, name: RemotePiName })),
		/** Takes a Pi off the list and ends its sign-in; answers whether the remote Pi could be told. */
		remove: method(obj({ pi: RemotePiId }), bool()),
	},
	ticks: {
		// No rung: an Admin's. Only an owner may call the methods (`server.ts`).
		manage: {
			label: messages.message("tickManage"),
			for: "people",
			gives: ["pis", "startSignIn", "signIn", "rename", "remove"],
		},
	},
});

/** The remote Pis thing's id. */
export type RemotePisId = IdOf<typeof RemotePisKind>;

/** The sign-in flow to a remote Pi (`sign-in-flow.ts`), and its one method: a pasted link. */
export const REMOTE_PI_FLOW = flowOf(RemotePisKind);
export const LINK_METHOD = "link";

/** The key of what a sign-in is for (`CredentialSignIns.start`'s `target.key`): a listed Pi, or a new one. */
export function signInTarget(pi: RemotePiId | undefined): string {
	return pi ?? "new";
}
