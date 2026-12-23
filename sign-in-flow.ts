// The sign-in flow to a remote Pi (`REMOTE_PI_FLOW`): the person pastes a link of that Pi's, a newcomer says their name,
// and where Cloudflare Access stands in front they approve in their browser first (`access.ts`). Auth runs it as an
// attempt and holds its credential until `RemotePis.adopt` keeps it. `server.ts` alone starts one, for an owner, so it
// checks no person. What a server answered never reaches a failure's words.

import { type Ctx, type PiRoamPrincipal, reportError } from "@earendil-works/pi-roam/v1";
import type { CredentialFlow, CredentialInteraction } from "@earendil-works/pi-roam/v1/server/auth";
import { AccessError, approve } from "./access.ts";
import { LINK_METHOD, REMOTE_PI_FLOW, type RemotePiId } from "./contract.ts";
import type { AccessGrant, RemotePiCredential } from "./credential.ts";
import { type PiLink, readLink } from "./links.ts";
import { messages } from "./messages.ts";
import { NEWCOMER_NAME_MAX, redeem, signOut } from "./remote-pi.ts";
import { RemotePis } from "./remote-pis.ts";

/** What a sign-in is for (`CredentialSignIns.start`'s `target.value`): the listed Pi it names, or a new one. */
export type RemotePiTarget = { readonly pi?: RemotePiId };

/** Signs in to a remote Pi; it answers a `RemotePiCredential`. */
export const remotePiSignInFlow: CredentialFlow = {
	flow: REMOTE_PI_FLOW,
	// Its failures are this plugin's own words (`failureOf`).
	failures: "own",
	methods: [{ method: LINK_METHOD, label: messages.message("methodLink") }],
	run: async (interaction, { thing, target }, ctx) => {
		try {
			// A page may start any flow for no thing, past the thing's own methods.
			if (thing === null) throw new Refusal(messages("openSettings"));
			// Only `server.ts` starts one for a thing, with this target.
			return await signIn(target as RemotePiTarget, interaction, ctx);
		} catch (error) {
			throw failureOf(error, interaction.signal, ctx);
		}
	},
};

/** A failure in this flow's own words, which the person reads as they are. */
class Refusal extends Error {}

/** What the target takes: a pasted link, or for a listed Pi perhaps Cloudflare's approval alone. */
async function signIn(
	{ pi }: RemotePiTarget,
	interaction: CredentialInteraction,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<RemotePiCredential> {
	if (pi === undefined) {
		const link = await askLink(interaction);
		return { kind: "signedIn", pi: null, origin: link.origin, ...(await redeemed(link, undefined, interaction)) };
	}
	const needs = await (await ctx.get(RemotePis, {})).signInNeeds({ pi }, ctx);
	if (needs === null) throw new Refusal(messages("notListed"));
	const { origin, accessToken } = needs;
	if (needs.needs === "approval") return { kind: "approved", pi, grant: await approved(origin, interaction) };
	const link = await askLink(interaction);
	if (link.origin !== origin) throw new Refusal(messages("otherPi", new URL(origin).host));
	return { kind: "signedIn", pi, origin, ...(await redeemed(link, accessToken ?? undefined, interaction)) };
}

/** The link the person pastes. */
async function askLink(interaction: CredentialInteraction): Promise<PiLink> {
	const read = readLink(await interaction.prompt({ type: "secret", message: messages("askLink") }));
	if (read.kind !== "link") throw new Refusal(messages(read.kind));
	return read.link;
}

/**
 * The sign-in `link` gives, through Cloudflare Access with `accessToken` while it takes that, else with a grant the
 * person approves on the way (`null`: none was needed).
 */
async function redeemed(
	link: PiLink,
	accessToken: string | undefined,
	interaction: CredentialInteraction,
): Promise<{ readonly token: string; readonly grant: AccessGrant | null }> {
	const { origin } = link;
	const { host } = new URL(origin);
	let grant: AccessGrant | null = null;
	let name: string | undefined;
	for (;;) {
		interaction.signal.throwIfAborted();
		interaction.notify({ type: "progress", message: messages("connecting", host) });
		const access = grant?.accessToken ?? accessToken;
		const answer = await redeem(link, { name, accessToken: access });
		if (interaction.signal.aborted) {
			// Cancelled while the link was redeemed: nobody will take this sign-in, so none is left on that Pi.
			if (answer.kind === "signedIn") {
				await signOut(origin, { token: answer.token, accessToken: access }, undefined);
			}
			throw interaction.signal.reason;
		}
		switch (answer.kind) {
			case "signedIn":
				return { token: answer.token, grant };
			case "name":
				name = await askName(host, answer.note, interaction);
				break;
			case "access":
				// Approved a moment ago and still turned away: asking again would change nothing.
				if (grant !== null) throw new Refusal(messages("accessRefused"));
				grant = await approved(origin, interaction);
				break;
			case "browserOnly":
				throw new Refusal(messages("accessBrowserOnly"));
			case "refused":
				throw new Refusal(messages("linkRefused"));
			case "unreachable":
				throw new Refusal(messages("unreachable"));
		}
	}
}

/** What people on the Pi at `host` are to call the person; the invite's `note` when they leave it empty. */
async function askName(host: string, note: string, interaction: CredentialInteraction): Promise<string> {
	for (;;) {
		const answer = await interaction.prompt({
			type: "text",
			message: messages("askName", host),
			...(note === "" ? {} : { placeholder: note }),
		});
		const name = (answer.trim() || note.trim()).slice(0, NEWCOMER_NAME_MAX);
		if (name !== "") return name;
	}
}

/** The grant the person approves at Cloudflare for the Pi at `origin`. The attempt's end gives it up. */
async function approved(origin: string, interaction: CredentialInteraction): Promise<AccessGrant> {
	const { signal } = interaction;
	const approval = await approve(origin);
	const giveUp = () => approval.close();
	signal.addEventListener("abort", giveUp, { once: true });
	if (signal.aborted) giveUp();
	try {
		interaction.notify({ type: "auth_url", url: approval.url });
		// Its host is said: any Pi can name a page of its own as Cloudflare's.
		const { host } = new URL(approval.url);
		interaction.notify({ type: "progress", message: messages("waitingApproval", host) });
		return await approval.grant;
	} finally {
		signal.removeEventListener("abort", giveUp);
	}
}

/** The words for each reason Cloudflare Access gave no grant. */
const ACCESS_PROBLEMS = {
	notOffered: "accessBrowserOnly",
	refused: "accessRefused",
	expired: "accessExpired",
	failed: "accessFailed",
} as const satisfies Record<AccessError["reason"], string>;

/** The failure an attempt ends with: this flow's words, or a cancel as it is, which nobody reads. */
function failureOf(error: unknown, signal: AbortSignal, ctx: Ctx<PiRoamPrincipal>): unknown {
	if (error instanceof Refusal || signal.aborted) return error;
	if (error instanceof AccessError) return new Refusal(messages(ACCESS_PROBLEMS[error.reason]));
	// This Pi's own trouble (its store, a listener that can't open): no request's failure comes here.
	reportError("switchboard: signing in to a remote Pi", error, ctx);
	return new Refusal(messages("signInFailed"));
}
