// The sign-in flow to a remote Pi: what it asks and tells, what it answers, and why it refuses, against a stand-in Pi.
// The last cases run it as Auth does, in a person's own attempt.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
	type AuthEvent,
	type AuthPrompt,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	contribute,
	defineFacet,
	type PiRoamPrincipal,
	type Reference,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import type { Attempt } from "@earendil-works/pi-roam/v1/auth";
import { CredentialFlows, type CredentialInteraction, CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { builtInPlugin, ids, testPlugin, within } from "@earendil-works/pi-roam/v1/testing";
import { LINK_METHOD, REMOTE_PI_FLOW, type RemotePiId } from "../contract.ts";
import type { RemotePiCredential } from "../credential.ts";
import { messages } from "../messages.ts";
import { switchboardPlugin } from "../plugin.ts";
import type { RemotePis } from "../remote-pis.ts";
import { type RemotePiTarget, remotePiSignInFlow } from "../sign-in-flow.ts";
import { approveInBrowser, StandInPi } from "./support/stand-in-pi.ts";

/** What signing in again to the listed Pi takes, as `RemotePis.signInNeeds` answers it. */
type Needs = Awaited<ReturnType<Reference<typeof RemotePis>["signInNeeds"]>>;

const THING = ids.thing("switchboard");
/** A listed Pi's id. */
const LISTED = "11111111-1111-4111-8111-111111111111" as RemotePiId;

/** Where a sign-in link is redeemed. */
const LINK_PATH = "/_pi-roam/sign-in/link/";
/** How long a wait for the stand-in to be asked may take. */
const PATIENCE = { interval: 5, timeout: 20_000 };

let pi: StandInPi;
beforeEach(async () => {
	pi = await StandInPi.start();
});
afterEach(async () => {
	mock.restoreAll();
	await pi.down();
});

/** How often a sign-in link came to the stand-in. */
const redeemings = () => pi.asked.filter(({ path }) => path === LINK_PATH).length;

/** A person at the sign-in form: answers each question, approves what they are sent to, and cancels when told to. */
class Person implements CredentialInteraction {
	readonly #cancel = new AbortController();
	readonly signal = this.#cancel.signal;
	/** What they were asked and told, in order. */
	readonly asked: AuthPrompt[] = [];
	readonly told: AuthEvent[] = [];
	readonly #answers: string[];
	/** What they do at Cloudflare's page: approve, unless a test says else. */
	atCloudflare: (address: string) => unknown = approveInBrowser;

	/** Answers the questions with `answers`, in order. */
	constructor(...answers: string[]) {
		this.#answers = answers;
	}

	async prompt(prompt: AuthPrompt): Promise<string> {
		this.asked.push(prompt);
		const answer = this.#answers.shift();
		assert.ok(answer !== undefined, `not expected: ${prompt.message}`);
		return answer;
	}

	notify(event: AuthEvent): void {
		this.told.push(event);
		if (event.type === "auth_url") void this.atCloudflare(event.url);
	}

	cancel(): void {
		this.#cancel.abort(new Error("cancelled"));
	}
}

/** Runs the flow for `person`, signing in to `target`, whose listed Pi takes `needs`. */
async function run(
	person: Person,
	{
		target = {},
		needs = null,
		thing = THING,
	}: { target?: RemotePiTarget; needs?: Needs; thing?: ThingId | null } = {},
): Promise<RemotePiCredential> {
	// The flow asks its context for the remote Pis alone, and them for this alone.
	const ctx = { get: async () => ({ signInNeeds: async () => needs }) } as unknown as Ctx<PiRoamPrincipal>;
	const options = { method: LINK_METHOD, thing, target };
	return (await remotePiSignInFlow.run(person, options, ctx)) as RemotePiCredential;
}

/** The listed Pi, taking `needs` to sign in again, with the access token kept for it. */
function listed(needs: "link" | "approval", accessToken: string | null = null) {
	return { target: { pi: LISTED }, needs: { origin: pi.origin, needs, accessToken } };
}

describe("signing in to a new Pi", () => {
	it("redeems the pasted link, asked for as a secret", async () => {
		const person = new Person(pi.signInLink());
		const credential = await run(person);
		assert.ok(credential.kind === "signedIn" && pi.signIns.has(credential.token));
		assert.deepEqual(credential, {
			kind: "signedIn",
			pi: null,
			origin: pi.origin,
			token: credential.token,
			grant: null,
		});
		assert.deepEqual(person.asked, [{ type: "secret", message: messages("askLink") }]);
		assert.deepEqual(person.told, [{ type: "progress", message: messages("connecting", new URL(pi.origin).host) }]);
	});

	it("asks a newcomer's name, the invite's note standing for an empty answer", async () => {
		const named = new Person(pi.inviteLink("Ann"), " Bea ");
		assert.equal((await run(named)).kind, "signedIn");
		assert.deepEqual(named.asked[1], {
			type: "text",
			message: messages("askName", new URL(pi.origin).host),
			placeholder: "Ann",
		});
		assert.equal(JSON.parse(pi.asked.at(-1)!.body).name, "Bea");
		await run(new Person(pi.inviteLink("Ann"), " "));
		assert.equal(JSON.parse(pi.asked.at(-1)!.body).name, "Ann");
	});

	it("asks the name again when there is none to take", async () => {
		const person = new Person(pi.inviteLink(""), "", "Bea");
		await run(person);
		assert.equal(person.asked.length, 3);
		assert.equal(person.asked[1]!.type === "text" && person.asked[1]!.placeholder, undefined);
		assert.equal(JSON.parse(pi.asked.at(-1)!.body).name, "Bea");
	});

	it("has the person approve at Cloudflare on the way, once for link and name", async () => {
		pi.front = "managedOAuth";
		const person = new Person(pi.inviteLink("Ann"), "Bea");
		const credential = await run(person);
		assert.ok(credential.kind === "signedIn" && credential.grant !== null);
		assert.ok(pi.accessTokens.has(credential.grant.accessToken));
		const { host } = new URL(pi.origin);
		const [connecting, page, ...rest] = person.told;
		assert.deepEqual(connecting, { type: "progress", message: messages("connecting", host) });
		assert.ok(page?.type === "auth_url" && page.url.startsWith(`${pi.origin}/oauth/authorize?`));
		assert.deepEqual(rest, [
			{ type: "progress", message: messages("waitingApproval", new URL(pi.origin).host) },
			connecting,
			connecting,
		]);
	});
});

describe("signing in again to a listed Pi", () => {
	it("takes Cloudflare's approval alone where that is all it needs", async () => {
		pi.front = "managedOAuth";
		const person = new Person();
		const credential = await run(person, listed("approval"));
		assert.ok(credential.kind === "approved" && pi.accessTokens.has(credential.grant.accessToken));
		assert.equal(credential.pi, LISTED);
		assert.deepEqual(person.asked, []);
	});

	it("takes a new link, with the access token kept while Cloudflare takes it", async () => {
		pi.front = "managedOAuth";
		pi.accessTokens.add("kept");
		const kept = await run(new Person(pi.signInLink()), listed("link", "kept"));
		assert.ok(kept.kind === "signedIn" && kept.pi === LISTED && kept.grant === null);
		const renewed = await run(new Person(pi.signInLink()), listed("link", "ended"));
		assert.ok(renewed.kind === "signedIn" && renewed.grant !== null);
	});

	it("refuses another Pi's link without using it, and a Pi no longer listed", async () => {
		const other = await StandInPi.start();
		try {
			await assert.rejects(run(new Person(other.signInLink()), listed("link")), {
				message: messages("otherPi", new URL(pi.origin).host),
			});
			assert.deepEqual(other.asked, []);
		} finally {
			await other.down();
		}
		await assert.rejects(run(new Person(), { target: { pi: LISTED } }), { message: messages("notListed") });
	});
});

describe("a refusal's words", () => {
	it("name what is wrong with a pasted text", async () => {
		await assert.rejects(run(new Person("hello")), { message: messages("notLink") });
		await assert.rejects(run(new Person(pi.origin)), { message: messages("noSecret") });
		const plain = "http://pi.example.com/_pi-roam/sign-in/link/#t";
		await assert.rejects(run(new Person(plain)), { message: messages("notHttps") });
		await assert.rejects(run(new Person(), { thing: null }), { message: messages("openSettings") });
	});

	it("tell a link the Pi doesn't take from a Pi in trouble", async () => {
		const link = pi.signInLink();
		await run(new Person(link));
		await assert.rejects(run(new Person(link)), { message: messages("linkRefused") });
		pi.broken = 502;
		await assert.rejects(run(new Person(pi.signInLink())), { message: messages("unreachable") });
	});

	it("tell why Cloudflare gave no approval", async () => {
		const link = pi.signInLink();
		pi.front = "browserOnly";
		await assert.rejects(run(new Person(link)), { message: messages("accessBrowserOnly") });
		pi.front = "managedOAuth";
		const denying = new Person(link);
		denying.atCloudflare = (address) => {
			const back = new URL(new URL(address).searchParams.get("redirect_uri")!);
			back.searchParams.set("state", new URL(address).searchParams.get("state")!);
			back.searchParams.set("error", "access_denied");
			return fetch(back);
		};
		await assert.rejects(run(denying), { message: messages("accessRefused") });
		const unlucky = new Person(link);
		unlucky.atCloudflare = (address) => {
			pi.broken = 503;
			return approveInBrowser(address);
		};
		await assert.rejects(run(unlucky), { message: messages("accessFailed") });
	});

	it("ask for one approval at most: a token Cloudflare turns away ends the attempt", async (test) => {
		pi.front = "managedOAuth";
		const person = new Person(pi.signInLink());
		const release = Promise.withResolvers<void>();
		person.atCloudflare = async (address) => {
			// Held at the second try, so its token has ended by the time Cloudflare looks.
			pi.holds.set(LINK_PATH, release.promise);
			await approveInBrowser(address);
			await test.waitFor(() => assert.equal(redeemings(), 2), PATIENCE);
			pi.endAccess();
			release.resolve();
		};
		await assert.rejects(run(person), { message: messages("accessRefused") });
		assert.equal(person.told.filter(({ type }) => type === "auth_url").length, 1);
	});

	it("say this Pi's own trouble as that, reported with no secret in it", async () => {
		const reported = mock.method(console, "error", () => {});
		const ctx = {
			get: async () => {
				throw new Error("the vault is locked");
			},
		} as unknown as Ctx<PiRoamPrincipal>;
		const options = { method: LINK_METHOD, thing: THING, target: { pi: LISTED } };
		await assert.rejects(remotePiSignInFlow.run(new Person(), options, ctx), { message: messages("signInFailed") });
		assert.equal(reported.mock.callCount(), 1);
	});
});

describe("a cancelled attempt", () => {
	it("leaves no sign-in behind when the link was being redeemed", async (test) => {
		const person = new Person(pi.signInLink());
		const release = Promise.withResolvers<void>();
		pi.holds.set(LINK_PATH, release.promise);
		const running = run(person);
		await test.waitFor(() => assert.equal(redeemings(), 1), PATIENCE);
		person.cancel();
		release.resolve();
		await assert.rejects(running, { message: "cancelled" });
		assert.equal(pi.asked.at(-1)!.path, "/_pi-roam/sign-out");
		assert.equal(pi.signIns.size, 0);
	});

	it("stops listening for Cloudflare's return, the link unused", async () => {
		pi.front = "managedOAuth";
		const person = new Person(pi.signInLink());
		let address = "";
		person.atCloudflare = (at) => {
			address = at;
			person.cancel();
		};
		await assert.rejects(run(person));
		await assert.rejects(approveInBrowser(address), TypeError);
		assert.equal(redeemings(), 1);
	});
});

describe("an attempt Auth runs", () => {
	/** Runs `fn` with a person's sign-ins on a server with Auth, as it ships, and this flow. */
	async function withSignIns(fn: (signIns: Reference<typeof CredentialSignIns>) => Promise<void>): Promise<void> {
		const flow = defineFacet((host) =>
			contribute(host, switchboardPlugin.id("sign-in"), (self) => {
				self.contribute(CredentialFlows, [remotePiSignInFlow]);
			}),
		);
		const stubs = [{ name: switchboardPlugin.name, facet: flow }];
		const auth = await testPlugin(builtInPlugin("auth"), { kind: "server", stubs }, context);
		try {
			const signIns = await auth.host.get(CredentialSignIns, { person: ids.person("ann") }, context);
			await fn(signIns);
			signIns.release();
		} finally {
			await auth.close(context);
		}
	}

	const start = { flow: REMOTE_PI_FLOW, method: LINK_METHOD, thing: THING, target: { key: "new", value: {} } };

	/** The attempt once it passes `reached`. */
	const attemptAt = (
		signIns: Reference<typeof CredentialSignIns>,
		what: string,
		reached: (attempt: Attempt) => boolean,
	) => until(signIns.attempt, (attempt) => attempt !== null && reached(attempt), within(what, context));

	it("asks for the link in this plugin's words and holds the credential, no secret in what the page gets", async () => {
		await withSignIns(async (signIns) => {
			const link = pi.signInLink();
			const attempt = await signIns.start(start, context);
			const asked = await attemptAt(
				signIns,
				"the question",
				(now) => now.status === "working" && now.prompt !== null,
			);
			assert.ok(asked?.status === "working" && asked.prompt?.type === "secret");
			assert.deepEqual(asked.prompt.said, { kind: "theirs", text: messages("askLink") });
			await signIns.answer({ prompt: asked.prompt.prompt, value: link }, context);
			const done = await attemptAt(signIns, "the end", ({ status }) => status === "done");
			const [token] = pi.signIns;
			assert.ok(token !== undefined);
			assert.ok(!JSON.stringify(done).includes(token) && !JSON.stringify(done).includes(link.split("#")[1]!));
			const { credential } = await signIns.adopt({ attempt, flow: REMOTE_PI_FLOW, thing: THING }, context);
			assert.deepEqual(credential, { kind: "signedIn", pi: null, origin: pi.origin, token, grant: null });
		});
	});

	it("ends with this plugin's words for what went wrong", async () => {
		const reported = mock.method(console, "error", () => {});
		await withSignIns(async (signIns) => {
			await signIns.start(start, context);
			const asked = await attemptAt(
				signIns,
				"the question",
				(now) => now.status === "working" && now.prompt !== null,
			);
			assert.ok(asked?.status === "working" && asked.prompt !== null);
			pi.broken = 502;
			await signIns.answer({ prompt: asked.prompt.prompt, value: pi.signInLink() }, context);
			const ended = await attemptAt(signIns, "the end", ({ status }) => status === "ended");
			assert.ok(ended?.status === "ended");
			assert.deepEqual(ended.failure.said, { kind: "theirs", text: messages("unreachable") });
		});
		assert.ok(!JSON.stringify(reported.mock.calls.map((call) => call.arguments)).includes("ann."));
	});
});
