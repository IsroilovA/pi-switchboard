// The links a person pastes to add a Pi, as Pi Roam makes them: "Sign in another device", an owner link, or an invite
// link. Each carries the Pi's address and a one-time secret. The text is untrusted.

import { isLoopback } from "@earendil-works/pi-roam/v1";

/** A Pi's link: its origin, the route its secret is posted to, and the secret. */
export type PiLink = { readonly origin: string; readonly path: string; readonly secret: string };

/**
 * What a pasted text is: a `link`, or why it is none: `notLink`, no link of a Pi's; `noSecret`, an address without its
 * secret; `notHttps`, a Pi elsewhere over plain HTTP.
 */
export type ReadLink =
	| { readonly kind: "link"; readonly link: PiLink }
	| { readonly kind: "notLink" | "noSecret" | "notHttps" };

/** The routes a link's secret is posted to, under the prefix Pi Roam uses and the one it still serves for older links. */
const LINK_PATH = /^\/_(?:pi-roam|p4)\/(?:sign-in\/(?:link|owner)|invite)\/$/;

/** An invite link with its secret in the path, as Pi Roam makes one through a relay, which may drop the part after `#`. */
const INVITE_IN_PATH = /^(\/_(?:pi-roam|p4)\/invite\/)([^/]+)$/;

/** Reads a pasted link; one without `https://` is read with it. */
export function readLink(text: string): ReadLink {
	const url = addressOf(text.trim());
	if (url === undefined) return { kind: "notLink" };
	// On this computer plain HTTP never leaves it (a tunnel's end, a test's Pi).
	if (url.protocol === "http:" && !isLoopback(url)) return { kind: "notHttps" };
	const secret = url.hash.slice(1);
	if (LINK_PATH.test(url.pathname)) return linkOf(url, url.pathname, secret);
	const [, path, inPath] = INVITE_IN_PATH.exec(url.pathname) ?? [];
	if (path !== undefined && inPath !== undefined) return linkOf(url, path, secret === "" ? inPath : secret);
	return { kind: url.pathname === "/" && secret === "" ? "noSecret" : "notLink" };
}

/** The web address `text` is; `undefined` for any other text, and for one naming a user. */
function addressOf(text: string): URL | undefined {
	const schemed = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
	// Without a scheme it must at least look like an address: a word alone is none.
	if (/\s/.test(text) || (!schemed && !/^[^/]+\.[^/]/.test(text))) return undefined;
	const written = schemed ? text : `https://${text}`;
	if (!URL.canParse(written)) return undefined;
	const url = new URL(written);
	if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
	return url.username === "" && url.password === "" ? url : undefined;
}

function linkOf({ origin }: URL, path: string, secret: string): ReadLink {
	return secret === "" ? { kind: "noSecret" } : { kind: "link", link: { origin, path, secret } };
}
