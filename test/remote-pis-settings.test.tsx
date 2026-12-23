// The remote Pis' Settings part (`remote-pis-settings.tsx`, `remote-pi-sign-in.tsx`, `rename-sheet.tsx`) on page
// stand-ins, with Auth's own sign-in form: how each status reads and what it offers; who sees controls; adding a Pi,
// signing in to one again, renaming and removing, with what is said of it and where the focus goes; and that the forms
// keep out of each other's way. The server is played here, the things' and Auth's objects both.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, forbidden } from "@earendil-works/pi-roam/v1";
import { type Attempt, type AttemptId, CredentialSignIn, type PromptId } from "@earendil-works/pi-roam/v1/auth";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	pageStandIns,
	type StandIn,
	type StandInValue,
	standIn,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import {
	LINK_METHOD,
	REMOTE_PI_FLOW,
	REMOTE_PIS_MAX,
	type RemotePi,
	type RemotePiId,
	type RemotePiStatus,
	RemotePisKind,
	signInTarget,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { RemotePisSettings, SETTINGS_READ } from "../remote-pis-settings.tsx";
import switchboardWeb from "../web.tsx";

const root = ids.workspace("pi");
const thing = ids.thing("remote-pis", RemotePisKind);

/** A listed Pi named `name`, its id and address made of the name. */
function pi(name: string, status: RemotePiStatus = "online"): RemotePi {
	const id = name.toLowerCase();
	// The test's own ids, in place of the server's.
	return { pi: `pi-${id}` as RemotePiId, name, address: `${id}.example`, status };
}

const OFFICE = pi("Office");
const HOME = pi("Home");

/** The server as a case plays it: the list, the person's sign-in, and what its calls answer. */
class Played {
	readonly pis: StandInValue<RemotePi[]>;
	readonly attempt = standInValue<Attempt | null>(null);
	/** What refuses a call, by method. */
	readonly refuses = new Map<string, Error>();
	/** Whether a removed Pi can be told. */
	told = true;
	#attempts = 0;

	constructor(pis: readonly RemotePi[]) {
		this.pis = standInValue<RemotePi[]>([...pis]);
	}

	/** Sets how the Pi listed as `name` stands. */
	stands(name: string, status: RemotePiStatus): void {
		this.pis.set(this.pis.value.map((row) => (row.name === name ? { ...row, status } : row)));
	}

	/** Starts a sign-in for `target`, which asks for a link; its id. */
	start(target: string): AttemptId {
		const id = String(++this.#attempts);
		// The test's own ids, in place of Auth's.
		const attempt = `attempt-${id}` as AttemptId;
		const prompt = `prompt-${id}` as PromptId;
		this.attempt.set({
			...attemptFor(attempt, target),
			status: "working",
			prompt: { prompt, type: "secret", said: { kind: "theirs", text: messages("askLink") } },
		});
		return attempt;
	}

	/** Ends the sign-in shown: finished, or failed with `why`. */
	end(why?: string): void {
		const { attempt, target } = this.attempt.value!;
		const base = attemptFor(attempt, target);
		this.attempt.set(
			why === undefined
				? { ...base, status: "done" }
				: { ...base, status: "ended", failure: { said: { kind: "theirs", text: why }, retry: "choose" } },
		);
	}

	get served(): readonly StandIn[] {
		return [this.#thing(), this.#signIns()];
	}

	#check(method: string): void {
		const refusal = this.refuses.get(method);
		if (refusal !== undefined) throw refusal;
	}

	#thing(): StandIn {
		return standIn(RemotePisKind, ({ self }) => ({
			pis: () => this.pis.watch(self),
			startSignIn: async ({ pi }) => this.start(signInTarget(pi)),
			signIn: async () => {
				const { target } = this.attempt.value!;
				this.attempt.set(null);
				this.#check("signIn");
				const listed = this.pis.value.find((row) => row.pi === target);
				if (listed === undefined) this.pis.set([...this.pis.value, pi("New")]);
				else this.stands(listed.name, "online");
				return (listed ?? pi("New")).pi;
			},
			rename: async ({ pi, name }) => {
				this.#check("rename");
				this.pis.set(this.pis.value.map((row) => (row.pi === pi ? { ...row, name } : row)));
				return null;
			},
			remove: async ({ pi }) => {
				this.#check("remove");
				this.pis.set(this.pis.value.filter((row) => row.pi !== pi));
				return this.told;
			},
		}));
	}

	#signIns(): StandIn {
		return {
			serve: (host, calls) =>
				host.serve(
					CredentialSignIn,
					(_params, _principal, _admitted, self) => {
						const record = (method: string, args: unknown) =>
							calls.record({ contract: CredentialSignIn.name, params: {}, method, args });
						return {
							flows: constant([
								{
									flow: REMOTE_PI_FLOW,
									methods: [{ method: LINK_METHOD, label: messages.message("methodLink") }],
								},
							]),
							attempt: this.attempt.watch(self),
							start: async () => {
								throw new Error("a sign-in for a thing starts through the thing");
							},
							answer: async (args) => {
								record("answer", args);
								this.end(args.value === GOOD_LINK ? undefined : messages("notLink"));
								return null;
							},
							cancel: async (args) => {
								record("cancel", args);
								if (this.attempt.value?.attempt === args.attempt) this.attempt.set(null);
								return null;
							},
						};
					},
					{ admit: () => constant(allow({})) },
				),
		};
	}
}

const GOOD_LINK = "https://new.example/_pi-roam/sign-in/link/#secret";

/** What every state of the sign-in `attempt` for `target` holds. */
function attemptFor(attempt: AttemptId, target: string) {
	return { attempt, flow: REMOTE_PI_FLOW, method: LINK_METHOD, thing, target, chose: null, notices: [] };
}

/** A part's route: none. */
const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };

/** The part, held as its host holds it. */
function Settings({ readOnly }: { readonly readOnly: boolean }) {
	const hold = useThing(RemotePisKind, root, thing, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<RemotePisSettings
			held={hold.held}
			kept={null}
			readOnly={readOnly}
			route={NO_ROUTE}
			thing={thing}
			workspace={root}
		/>
	) : null;
}

let page: PageStandIns | undefined;
afterEach(async () => {
	const opened = page;
	page = undefined;
	if (opened === undefined) return;
	try {
		assert.deepEqual(opened.errors, []);
	} finally {
		await opened.close(context);
	}
});

/** The part on a page whose server is `played`, for an owner at a desktop unless said otherwise. */
async function opened(
	played: Played,
	{ owner = true, readOnly = false, viewport = DESKTOP } = {},
): Promise<PageStandIns> {
	page = await pageStandIns(
		{
			as: { person: ids.person("olga"), name: "Olga", owner },
			builtIns: ["things", "auth"],
			facets: [{ name: "switchboard", facet: switchboardWeb }],
			tree: {
				workspace: root,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing, kind: RemotePisKind.name, name: "Pi Switchboard", ticks: ["manage"] }],
			},
			serve: played.served,
			viewport,
		},
		context,
	);
	page.render(<Settings readOnly={readOnly} />);
	await page.screen.findByRole("region", { name: "Remote Pis" });
	return page;
}

/** The arguments of each call of `method` the page made. */
function calls(on: PageStandIns, method: string): readonly unknown[] {
	return on.log.calls.flatMap((call) => (call.method === method ? [call.args] : []));
}

/** A Pi's row, while it is listed. */
function rowOf({ pi }: RemotePi): HTMLElement | null {
	return document.querySelector(`[data-remote-pi="${pi}"]`);
}

/** Waits until the focus is on the control named `name`. */
function focused(name: string): Promise<void> {
	return waitFor(() => assert.equal(document.activeElement?.getAttribute("aria-label"), name));
}

/** The part's status line, there from its start. */
function statusLine(): HTMLElement {
	return document.querySelector<HTMLElement>('[data-remote-pis] [role="status"]')!;
}

/** Waits until the part's status line says `text`: the line as it is now, not one that comes with its text. */
function says(text: string): Promise<void> {
	const line = statusLine();
	return waitFor(() => assert.equal(line.textContent, text));
}

/** Pastes `link` into the one question shown and answers. */
async function paste(on: PageStandIns, link: string): Promise<void> {
	const field = await on.screen.findByLabelText<HTMLInputElement>(messages("askLink"));
	await on.user.click(field);
	await on.user.paste(link);
	await on.user.click(on.screen.getByRole("button", { name: "Continue" }));
}

describe("the list of remote Pis", () => {
	const PRESSES = ["Sign in again", "Approve"];
	const cases: readonly (readonly [RemotePiStatus, string, readonly string[]])[] = [
		["checking", "Checking…", []],
		["online", "Online", []],
		["offline", "Not reachable", []],
		["signedOut", "Signed out", ["Sign in again"]],
		["approvalNeeded", "Needs your approval at Cloudflare", ["Approve"]],
		["browserOnly", "Cloudflare lets in browsers only. Its owner can turn on Managed OAuth there.", []],
	];
	for (const [status, words, presses] of cases) {
		it(`says how a Pi stands and offers what helps (${status})`, async () => {
			const on = await opened(new Played([pi("Office", status)]));
			await on.screen.findByText(`office.example · ${words}`);
			await on.screen.findByRole("button", { name: "Add a Pi" });
			for (const press of presses) await on.screen.findByRole("button", { name: press });
			for (const press of PRESSES.filter((name) => !presses.includes(name))) {
				assert.equal(on.screen.queryAllByRole("button", { name: press }).length, 0, press);
			}
		});
	}

	it("says when there is none yet", async () => {
		const on = await opened(new Played([]));
		await on.screen.findByText("None yet.");
	});

	it("offers no more to add once the list is full, and says why", async () => {
		const on = await opened(new Played(Array.from({ length: REMOTE_PIS_MAX }, (_, n) => pi(`P${n}`))));
		await on.screen.findByText("Remove a Pi before adding another.");
		assert.equal(on.screen.queryAllByRole("button", { name: "Add a Pi" }).length, 0);
	});
});

describe("who may change the list", () => {
	const NEEDY = [pi("Office", "signedOut"), pi("Home", "approvalNeeded")];

	// An Admin holds Manage, yet every call answers only an owner: the buttons were shown and always failed.
	it("shows an Admin who is no owner the list and no control", async () => {
		const on = await opened(new Played(NEEDY), { owner: false });
		await on.screen.findByText("Office");
		assert.equal(on.screen.queryAllByRole("button").length, 0);
		assert.equal(on.screen.queryAllByText(/To add a Pi/).length, 0);
		await on.screen.findByText(messages("ownerOnly"));
	});

	it("shows an owner no control where the part is read only", async () => {
		const on = await opened(new Played(NEEDY), { readOnly: true });
		await on.screen.findByText("Office");
		assert.equal(on.screen.queryAllByRole("button").length, 0);
	});
});

describe("adding a Pi", () => {
	it("asks for the link, lists the Pi, says so and goes to its row", async () => {
		const played = new Played([OFFICE]);
		const on = await opened(played);
		await on.user.click(await on.screen.findByRole("button", { name: "Add a Pi" }));
		await paste(on, GOOD_LINK);
		await says("You're signed in to “New”.");
		await focused("Rename New");
		assert.deepEqual(calls(on, "startSignIn"), [{ method: LINK_METHOD }]);
		assert.deepEqual(calls(on, "signIn"), [{ attempt: "attempt-1" }]);
		await on.screen.findByRole("button", { name: "Add a Pi" });
	});

	it("leaves the focus where the person put it meanwhile", async () => {
		const played = new Played([OFFICE]);
		const on = await opened(played);
		await on.user.click(await on.screen.findByRole("button", { name: "Add a Pi" }));
		await on.screen.findByLabelText(messages("askLink"));
		on.screen.getByRole("button", { name: "Rename Office" }).focus();
		played.end();
		await says("You're signed in to “New”.");
		await new Promise((resolve) => requestAnimationFrame(resolve));
		await focused("Rename Office");
	});

	// A step that failed stood there for good: it could be neither tried again nor put away.
	it("says why it failed, asks again, and goes back to its press on Cancel", async () => {
		const on = await opened(new Played([]));
		await on.user.click(await on.screen.findByRole("button", { name: "Add a Pi" }));
		await paste(on, "https://new.example");
		assert.equal((await on.screen.findByRole("alert")).textContent, messages("notLink"));
		await on.user.click(on.screen.getByRole("button", { name: "Try again" }));
		await on.screen.findByLabelText(messages("askLink"));
		assert.equal(on.screen.queryAllByRole("alert").length, 0);
		await on.user.click(on.screen.getByRole("button", { name: "Cancel" }));
		await on.screen.findByRole("button", { name: "Add a Pi" });
		assert.deepEqual(calls(on, "signIn"), []);
	});

	it("says why a finished sign-in wasn't kept, its press back to start over", async () => {
		const played = new Played([]);
		played.refuses.set("signIn", forbidden("test: refused", { message: messages.message("tooMany") }));
		const on = await opened(played);
		await on.user.click(await on.screen.findByRole("button", { name: "Add a Pi" }));
		await paste(on, GOOD_LINK);
		assert.equal((await on.screen.findByRole("alert")).textContent, messages("tooMany"));
		await on.screen.findByRole("button", { name: "Add a Pi" });
		assert.equal(statusLine().textContent, "");
	});
});

describe("signing in to a listed Pi again", () => {
	for (const [status, press] of [
		["signedOut", "Sign in again"],
		["approvalNeeded", "Approve"],
	] as const) {
		it(`signs in to that Pi, then says so and goes to its row (${press})`, async () => {
			const office = pi("Office", status);
			const on = await opened(new Played([HOME, office]));
			await on.user.click(await on.screen.findByRole("button", { name: press }));
			await paste(on, GOOD_LINK);
			await says("You're signed in to “Office”.");
			await focused("Rename Office");
			assert.deepEqual(calls(on, "startSignIn"), [{ method: LINK_METHOD, pi: office.pi }]);
			await waitFor(() => assert.equal(on.screen.queryAllByRole("button", { name: press }).length, 0));
		});
	}

	it("goes on while the Pi can't be reached for a moment", async () => {
		const played = new Played([pi("Office", "approvalNeeded")]);
		const on = await opened(played);
		await on.user.click(await on.screen.findByRole("button", { name: "Approve" }));
		await on.screen.findByLabelText(messages("askLink"));
		played.stands("Office", "offline");
		await on.screen.findByText("office.example · Not reachable");
		await paste(on, GOOD_LINK);
		await says("You're signed in to “Office”.");
		assert.deepEqual(calls(on, "cancel"), []);
	});
});

describe("the sign-in forms beside each other", () => {
	it("starts one Pi's sign-in in place of another's, each in its own form", async () => {
		const office = pi("Office", "signedOut");
		const on = await opened(new Played([office]));
		await on.user.click(await on.screen.findByRole("button", { name: "Add a Pi" }));
		await on.screen.findByLabelText(messages("askLink"));
		await on.user.click(on.screen.getByRole("button", { name: "Sign in again" }));
		const own = within(await on.screen.findByRole("listitem", { name: "Office" }));
		await own.findByLabelText(messages("askLink"));
		await on.screen.findByRole("button", { name: "Add a Pi" });
		await paste(on, GOOD_LINK);
		await says("You're signed in to “Office”.");
		assert.deepEqual(calls(on, "signIn"), [{ attempt: "attempt-2" }]);
		assert.deepEqual(calls(on, "cancel"), [], "neither form ends the other's");
	});

	it("neither shows nor keeps a sign-in another page started", async () => {
		const played = new Played([]);
		const on = await opened(played);
		await on.screen.findByRole("button", { name: "Add a Pi" });
		played.start(signInTarget(undefined));
		played.end();
		// A change after it, so the finished sign-in reached the page too.
		played.pis.set([OFFICE]);
		await on.screen.findByText("Office");
		await on.screen.findByRole("button", { name: "Add a Pi" });
		assert.deepEqual(calls(on, "signIn"), []);
	});

	it("cancels the sign-in under way when the part is left", async () => {
		const on = await opened(new Played([]));
		await on.user.click(await on.screen.findByRole("button", { name: "Add a Pi" }));
		await on.screen.findByLabelText(messages("askLink"));
		on.render(null);
		await waitFor(() => assert.deepEqual(calls(on, "cancel"), [{ attempt: "attempt-1" }]));
	});
});

describe("renaming a Pi", () => {
	for (const [width, viewport] of [
		["desktop", DESKTOP],
		["phone", PHONE],
	] as const) {
		it(`renames it in a sheet and goes back to its row (${width})`, async () => {
			const on = await opened(new Played([OFFICE]), { viewport });
			await on.user.click(await on.screen.findByRole("button", { name: "Rename Office" }));
			const field = await on.screen.findByRole<HTMLInputElement>("textbox", { name: "Name" });
			assert.equal(field.value, "Office");
			await on.user.clear(field);
			await on.user.type(field, "  Studio {Enter}");
			await on.screen.findByText("Studio");
			await waitFor(() => assert.equal(on.screen.queryAllByRole("dialog").length, 0));
			assert.deepEqual(calls(on, "rename"), [{ pi: OFFICE.pi, name: "Studio" }]);
			await focused("Rename Studio");
		});
	}

	it("sends nothing for an empty name or the same one", async () => {
		const on = await opened(new Played([OFFICE]));
		await on.user.click(await on.screen.findByRole("button", { name: "Rename Office" }));
		const field = await on.screen.findByRole("textbox", { name: "Name" });
		await on.user.type(field, "{Enter}");
		await on.user.clear(field);
		await on.user.type(field, "  {Enter}");
		await on.user.click(on.screen.getByRole("button", { name: "Cancel" }));
		await focused("Rename Office");
		assert.equal(on.screen.queryAllByRole("dialog").length, 0);
		assert.deepEqual(calls(on, "rename"), []);
	});

	it("keeps the sheet and what was typed when it is refused, and says why", async () => {
		const played = new Played([OFFICE]);
		played.refuses.set("rename", forbidden("test: refused", { message: messages.message("ownerOnly") }));
		const on = await opened(played);
		await on.user.click(await on.screen.findByRole("button", { name: "Rename Office" }));
		const field = await on.screen.findByRole<HTMLInputElement>("textbox", { name: "Name" });
		await on.user.type(field, " 2{Enter}");
		assert.equal((await on.screen.findByRole("alert")).textContent, messages("ownerOnly"));
		assert.equal(field.value, "Office 2");
	});
});

describe("removing a Pi", () => {
	/** Asks to remove the Pi `name` and says yes. */
	async function remove(on: PageStandIns, name: string): Promise<void> {
		await on.user.click(await on.screen.findByRole("button", { name: `Remove ${name}` }));
		await on.screen.findByText(`Remove “${name}”?`);
		await on.user.click(await on.screen.findByRole("button", { name: "Remove" }));
	}

	it("asks first, then removes it, says so and goes to the next row", async () => {
		const on = await opened(new Played([OFFICE, HOME]));
		await remove(on, "Office");
		await says("“Office” was removed.");
		assert.ok(rowOf(OFFICE) === null);
		await focused("Remove Home");
		assert.deepEqual(calls(on, "remove"), [{ pi: OFFICE.pi }]);
	});

	it("goes to the list once no row comes after it", async () => {
		const on = await opened(new Played([OFFICE]));
		await remove(on, "Office");
		await on.screen.findByText("None yet.");
		await focused("Remote Pis");
	});

	// The notice came with its element, so no screen reader said it, and it didn't name the Pi.
	it("says which Pi couldn't be told, in the status line there from the start", async () => {
		const played = new Played([OFFICE, HOME]);
		played.told = false;
		const on = await opened(played);
		const said = says(messages("stillSignedIn", "Office"));
		await remove(on, "Office");
		await said;
	});

	it("keeps the Pi and the question when it is refused, and says why", async () => {
		const played = new Played([OFFICE]);
		played.refuses.set("remove", forbidden("test: refused", { message: messages.message("ownerOnly") }));
		const on = await opened(played);
		await remove(on, "Office");
		assert.equal((await on.screen.findByRole("alert")).textContent, messages("ownerOnly"));
		assert.ok(rowOf(OFFICE) !== null);
		assert.equal(statusLine().textContent, "");
	});
});
