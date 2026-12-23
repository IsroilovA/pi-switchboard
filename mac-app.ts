// What this plugin relies on of the Mac app: how it lists and opens Pis it reaches through Radius, and how it keeps such
// a Pi's page open. None of it is a public contract: it was read in the app's Swift source (`apps/roam-mac/PiKit`:
// `RadiusCommands`, `RadiusConnection`, `ViewCookie`, `PageSignIn`, `CommandChannel`; earendil-works/pi at ee5eb9e,
// 2026-12-23) and an update may change it: compare those files then. Once the app opens a Pi
// at an address by itself, this file and `switcher.ts` go; the gateway keeps what a browser needs.
//
// Opening a Pi: the app asks `radius-pis` and goes on only with an `online` one; asks `radius-open` for a grant's
// address, https or `http://127.0.0.1`; exchanges it for a cookie, which it puts into the web view itself; opens
// `/_pi-roam/signed-in` there, posts to the sign-in path from that page and keeps the token it answers with.

import { obj, opt, str } from "@earendil-works/pi-roam/v1";
import { RemotePiId } from "./contract.ts";

/** How long the app waits for a command's answer before it gives up. */
export const APP_PATIENCE_MS = 5_000;

/** The command listing the Pis. */
export const LIST_COMMAND = "radius-pis";

/** How the app shows a listed Pi: it opens an `online` one alone. */
export type AppStatus = "online" | "offline" | "unknown";

/**
 * What `radius-pis` answers. The app names a Pi by `gateway`, its organization's `id` and `server` (a UUID in lowercase),
 * and restores a window by that name, so none of them may change. The organization's `name` titles the section.
 * `hostBridge`: the page speaks to the window around it, as every Pi Roam page does; the app opens no other.
 */
export type ListAnswer = {
	readonly kind: "pis";
	readonly gateway: string;
	readonly organization: { readonly id: string; readonly name: string };
	readonly pis: {
		readonly server: string;
		readonly name: string;
		readonly status: AppStatus;
		readonly hostBridge: boolean;
	}[];
};

/** The command opening one of them. */
export const OPEN_COMMAND = "radius-open";

/**
 * `radius-open`'s arguments: the Pi's `server` as listed. `path` is always `/`, and `organization` comes only for a Pi
 * listed as another person's: neither is used here.
 */
export const OpenArgs = obj({ server: RemotePiId, path: str(), organization: opt(str()) });

/** What `radius-open` answers: a grant's address, or that the Pi can't be opened. */
export type OpenAnswer = { readonly kind: "grant"; readonly url: string } | { readonly kind: "notFound" };

/** How the app exchanges a grant: this method, answered with this status and one cookie, else it takes it as refused. */
export const EXCHANGE = { method: "GET", status: 204 } as const;

/** How long the cookie lasts, as Radius's does: the app renews an open page's every six hours, with a fresh grant. */
export const COOKIE_LASTS_MS = 12 * 60 * 60_000;

/** Where the app signs a page in, by a POST: Pi Roam's own prefix, and the one it had before. */
export const SIGN_IN_PATHS: ReadonlySet<string> = new Set(["/_pi-roam/sign-in/radius/", "/_p4/sign-in/radius/"]);

/** What the sign-in answers: the page keeps `token` as its sign-in. */
export type SignInAnswer = { readonly token: string };

/**
 * Where a page whose cookie ended is sent: the app takes a navigation to `/pi/forward`, on an origin other than the
 * page's, as the Pi lost, and opens it again at `route` with a fresh grant. The page's own is `127.0.0.1` at `port`.
 */
export function lostPageAddress(port: number, route: string): string {
	return `http://localhost:${port}/pi/forward?path=${encodeURIComponent(route)}`;
}
