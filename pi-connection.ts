// One remote Pi's connection: its secret in memory, its gateway, how the Pi stands, and the renewal of the grant that
// lets it past Cloudflare Access. It alone changes that Pi's secret, so whatever does (a renewal, a sign-in again) starts
// from the newest one.
//
// The check finds how the Pi stands: whoever has a doubt (a request Cloudflare turned away, a new sign-in) starts one
// afresh. A renewal Cloudflare refuses says so at once, for the requests waiting on it. What failed (reading or saving in
// the vault, the gateway's port) is tried again by the next check.
//
// Cloudflare may take a refresh token once. So one renewal runs at a time, always with the newest grant, and the
// connection's end waits for one under way. A renewal that got no answer is tried again with the same token, as nobody
// can know whether it was taken.

import { nul, obj, oneOf, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ACCESS_TIMEOUT_MS, AccessError, renew } from "./access.ts";
import type { RemotePiStatus } from "./contract.ts";
import { type AccessGrant, newGatewayKey, type RemotePiSecret } from "./credential.ts";
import { type Gateway, openGateway } from "./gateway.ts";
import type { GatewayCredentials } from "./gateway-heads.ts";
import { type Standing, signOut, standing } from "./remote-pi.ts";
import type { KeptPi } from "./store.ts";

/**
 * What signing in again to a listed Pi takes: a new `link`, or Cloudflare Access's `approval` alone; at which origin, and
 * the access token that opens it now (`null`: none).
 */
export const SignInNeeds = obj({
	origin: str(),
	needs: oneOf("link", "approval"),
	accessToken: union([str(), nul()]),
});

/** What signing in again to a listed Pi takes (see `SignInNeeds`). */
export type SignInNeeds = Static<typeof SignInNeeds>;

/** What a connection works with. No caller's end cancels a write: it may be a grant that replaced a used one. */
export type PiConnectionParts = {
	/** The Pi as kept when the connection is made. Its origin never changes. */
	readonly kept: KeptPi;
	/** Its secret as kept; `null` when it can't be read here. Rejects while the vault fails. */
	readonly readSecret: () => Promise<RemotePiSecret | null>;
	readonly keepSecret: (secret: RemotePiSecret) => Promise<void>;
	readonly keepPort: (port: number) => Promise<void>;
	/** Told each new status, never after `close`. */
	readonly statusChanged: (status: RemotePiStatus) => void;
	/** Told of a failure nobody waits for: `what` it was doing. */
	readonly failed: (what: string, error: unknown) => void;
};

/** A check under way: `stop` ends it, and what it finds counts no more. */
type Check = { readonly stop: AbortController; readonly done: Promise<void> };

/** What a renewal came to: `ended`, the person approves again; `later`, Cloudflare gave no answer to go by. */
type Renewal = "renewed" | "ended" | "later";

/** The statuses only the person can change: no request goes to the Pi until a check finds another. */
const NEEDS_PERSON: ReadonlySet<RemotePiStatus> = new Set(["signedOut", "approvalNeeded", "browserOnly"]);

/** How long a Pi has to take the end of a sign-in. */
export const TELL_MS = 5_000;

/** How long `close` waits for a renewal and its save: longer than Cloudflare has to answer. */
const CLOSE_MS = ACCESS_TIMEOUT_MS + 5_000;

/** One remote Pi's connection (see the file's head). It does nothing until asked: `check` starts it. */
export class PiConnection {
	readonly #parts: PiConnectionParts;
	/** `undefined`: not read yet; `null`: it can't be read here now, and signing in again replaces it. */
	#secret: RemotePiSecret | null | undefined;
	/** The secret as the vault last had it: another one in `#secret` is still to be saved. */
	#saved: RemotePiSecret | null | undefined;
	#gateway: Gateway | undefined;
	/** The sign-ins replaced, ended at the Pi once the vault has the new one: until then a restart needs them. */
	readonly #replaced = new Set<string>();
	/** The gateway's port as last kept. */
	#keptPort: number | null;
	#status: RemotePiStatus = "checking";
	#checkedAt = 0;
	/** The access token Cloudflare turned away, until a check looked into it. */
	#refused: string | undefined;
	#starting: Promise<void> | undefined;
	#checking: Check | undefined;
	#renewing: Promise<Renewal> | undefined;
	/** The saves so far, one after another; never rejects. */
	#saving: Promise<void> = Promise.resolve();
	#closed = false;

	constructor(parts: PiConnectionParts) {
		this.#parts = parts;
		this.#keptPort = parts.kept.port;
	}

	/** How the Pi stands, as last found. */
	get status(): RemotePiStatus {
		return this.#status;
	}

	/** When a check last found that (ms since 1970; 0: none yet). */
	get checkedAt(): number {
		return this.#checkedAt;
	}

	/** Finds how the Pi stands, joining a check under way. Never rejects. */
	check(): Promise<void> {
		if (this.#closed) return Promise.resolve();
		this.#checking ??= this.#newCheck();
		return this.#checking.done;
	}

	/** An address that opens the Pi once; `null` when it can't be opened now. */
	async pass(): Promise<string | null> {
		await this.#start();
		const credentials = await this.#credentials();
		return credentials === undefined ? null : (this.#gateway?.pass() ?? null);
	}

	/** What signing in again takes. */
	async signInNeeds(): Promise<SignInNeeds> {
		await this.#start();
		const accessToken = (await this.#accessToken()) ?? null;
		const { origin } = this.#parts.kept;
		return { origin, needs: this.#status === "approvalNeeded" ? "approval" : "link", accessToken };
	}

	/**
	 * Takes a new sign-in, with the grant it came through (`null`: the one it has still opens the Pi), and ends the one
	 * before. Rejects, having taken nothing, while the vault fails to say which that was.
	 */
	async signedIn(token: string, grant: AccessGrant | null): Promise<void> {
		const before = await this.#read();
		if (before !== null && before.token !== token) this.#replaced.add(before.token);
		await this.#take({
			token,
			grant: grant ?? before?.grant ?? null,
			key: before?.key ?? newGatewayKey(),
		});
	}

	/** Takes a new grant for the sign-in it has. */
	async approved(grant: AccessGrant): Promise<void> {
		const before = await this.#read();
		// No sign-in to approve for: a link is what helps.
		if (before !== null) await this.#take({ ...before, grant });
	}

	/** Reads the secret while the store still has it, for `signOut` after its removal. Never rejects. */
	async remember(): Promise<void> {
		await settledWithin(this.#read(), TELL_MS);
	}

	/** Ends the sign-in at the Pi, also after `close`; whether the Pi took it. */
	async signOut(): Promise<boolean> {
		// Cloudflare lets it through with a token that still works alone.
		await settledWithin(this.#renewDue() ? this.#renew() : Promise.resolve(this.#renewing), TELL_MS);
		return this.#secret ? this.#end(this.#secret.token) : false;
	}

	/** Closes the gateway and stops the checks; waits a while for a renewal under way and its save. */
	async close(): Promise<void> {
		this.#closed = true;
		this.#stopCheck();
		// Cloudflare may have taken the refresh token already: cut off here, the grant replacing it would be lost and the
		// person would approve again. That holds for a reload of the plugin. When the whole Pi stops in that moment, or
		// crashes, the grant is still lost: Chord ends every store at once, and nothing can be written ahead of the answer.
		const ending = Promise.allSettled([this.#gateway?.close(), this.#starting, this.#renewing]);
		await settledWithin(
			ending.then(() => this.#save()),
			CLOSE_MS,
		);
	}

	/** Uses `secret` from now on, looks how the Pi stands with it, and saves it. */
	#take(secret: RemotePiSecret): Promise<void> {
		this.#secret = secret;
		this.#setStatus("checking");
		const saved = this.#save();
		void this.#checkAnew();
		return saved;
	}

	/** Its secret, read until there is one; `null` when it can't be read here now. Rejects while the vault fails. */
	async #read(): Promise<RemotePiSecret | null> {
		if (this.#secret) return this.#secret;
		const kept = await this.#parts.readSecret();
		// Another read may have ended first, and what it found been replaced since.
		if (!this.#secret) {
			this.#secret = kept;
			this.#saved = kept;
		}
		return this.#secret;
	}

	/** Saves the secret as it is, unless it is, once the saves before are done. Never rejects: the next check tries again. */
	#save(): Promise<void> {
		this.#saving = this.#saving.then(async () => {
			const secret = this.#secret;
			if (!secret || secret === this.#saved) return;
			try {
				await this.#parts.keepSecret(secret);
				this.#saved = secret;
			} catch (error) {
				this.#parts.failed("saving a remote Pi's sign-in", error);
				return;
			}
			for (const token of this.#replaced) void this.#end(token);
			this.#replaced.clear();
		});
		return this.#saving;
	}

	/** Reads the secret and opens the gateway unless that is done. Never rejects: the next call tries what failed again. */
	#start(): Promise<void> {
		this.#starting ??= this.#open()
			.catch((error: unknown) => this.#parts.failed("starting a remote Pi's connection", error))
			.finally(() => {
				this.#starting = undefined;
			});
		return this.#starting;
	}

	async #open(): Promise<void> {
		const secret = await this.#read();
		if (secret === null || this.#closed) return;
		this.#gateway ??= await this.#openGateway(secret);
		const port = this.#gateway?.port;
		if (port === undefined || port === this.#keptPort) return;
		await this.#parts.keepPort(port);
		this.#keptPort = port;
	}

	/** The gateway, open; `undefined` when the connection was closed while it opened. */
	async #openGateway(secret: RemotePiSecret): Promise<Gateway | undefined> {
		const { kept } = this.#parts;
		const gateway = await openGateway({
			target: kept.origin,
			key: Buffer.from(secret.key, "base64url"),
			port: kept.port,
			credentials: () => this.#credentials(),
			accessRefused: (accessToken) => this.#accessRefused(accessToken),
		});
		if (!this.#closed) return gateway;
		// Nobody else knows this gateway.
		await gateway.close();
		return undefined;
	}

	#newCheck(): Check {
		const stop = new AbortController();
		const done = this.#find(stop.signal)
			.catch((error: unknown): RemotePiStatus => {
				this.#parts.failed("checking a remote Pi", error);
				return "offline";
			})
			.then((found) => {
				// Its callers want how the Pi stands now: they wait for the check that took over, if one did.
				if (stop.signal.aborted) return this.#checking?.done;
				this.#checking = undefined;
				this.#refused = undefined;
				this.#checkedAt = Date.now();
				this.#setStatus(found);
				return undefined;
			});
		return { stop, done };
	}

	/** A check from now on: one under way asked with what no longer holds. */
	#checkAnew(): Promise<void> {
		this.#stopCheck();
		return this.check();
	}

	#stopCheck(): void {
		this.#checking?.stop.abort();
		this.#checking = undefined;
	}

	/** How the Pi stands, the grant renewed once if that may help. */
	async #find(signal: AbortSignal): Promise<RemotePiStatus> {
		await this.#start();
		if (this.#secret === null) return "signedOut";
		if (this.#gateway === undefined) return "offline";
		// Not waited for: a vault that fails says nothing of how the Pi stands.
		void this.#save();
		let renewal = this.#renewDue() ? await this.#renew() : undefined;
		let found = await this.#ask(signal);
		if (found === "access" && renewal === undefined) {
			renewal = await this.#renew();
			if (renewal === "renewed") found = await this.#ask(signal);
		}
		switch (found) {
			case "signedIn":
				return "online";
			case "access":
				// Without Cloudflare's word on the grant, the person would approve for nothing.
				return renewal === "later" ? "offline" : "approvalNeeded";
			default:
				return found;
		}
	}

	/** What the Pi, or Cloudflare in front of it, answers to the sign-in and the grant now. */
	#ask(signal: AbortSignal): Promise<Standing> {
		const { token, grant } = this.#secret ?? {};
		return standing(this.#parts.kept.origin, { token, accessToken: grant?.accessToken }, signal);
	}

	/** What a request carries now; `undefined` while only the person can help, or the Pi's access can't be renewed. */
	async #credentials(): Promise<GatewayCredentials | undefined> {
		// Turned away a moment ago: sent again it would be turned away again.
		if (this.#refused !== undefined && this.#refused === this.#secret?.grant?.accessToken) await this.check();
		const accessToken = await this.#accessToken();
		if (!this.#secret || NEEDS_PERSON.has(this.#status)) return undefined;
		const { token, grant } = this.#secret;
		return grant !== null && accessToken === undefined ? undefined : { token, accessToken };
	}

	/** The access token that opens the Pi now, renewed in time; `undefined`: none, or none that still works. */
	async #accessToken(): Promise<string | undefined> {
		if (this.#renewDue()) {
			const renewal = this.#renew();
			// While the token still works no request waits for the next one.
			if (!this.#grantHolds()) await renewal;
		}
		return this.#grantHolds() ? this.#secret?.grant?.accessToken : undefined;
	}

	/** Cloudflare turned a request away that carried `accessToken`. */
	#accessRefused(accessToken: string): void {
		// Requests come back in any order: this one's token may be replaced since, or looked into already.
		if (accessToken !== this.#secret?.grant?.accessToken || accessToken === this.#refused) return;
		this.#refused = accessToken;
		void this.#checkAnew();
	}

	/** Whether the grant's access token ended or is about to. */
	#renewDue(): boolean {
		const grant = this.#secret?.grant;
		return grant ? grant.renewAt <= Date.now() : false;
	}

	/** Whether there is a grant whose access token has not ended. */
	#grantHolds(): boolean {
		const grant = this.#secret?.grant;
		return grant ? grant.expiresAt > Date.now() : false;
	}

	/** Renews the grant, joining a renewal under way. Never rejects. */
	#renew(): Promise<Renewal> {
		this.#renewing ??= this.#renewGrant()
			.catch((error: unknown): Renewal => {
				this.#parts.failed("renewing a Cloudflare access", error);
				return "later";
			})
			.finally(() => {
				this.#renewing = undefined;
			});
		return this.#renewing;
	}

	async #renewGrant(): Promise<Renewal> {
		const grant = this.#secret?.grant;
		if (!grant) return "ended";
		const renewed = await renewedOf(grant);
		if (renewed === undefined) return "later";
		// Approved anew meanwhile: that grant stands.
		if (!this.#secret || this.#secret.grant !== grant) return "renewed";
		this.#secret = { ...this.#secret, grant: renewed };
		// Requests go on with it at once; `close` waits for the save.
		void this.#save();
		if (renewed !== null) return "renewed";
		this.#setStatus("approvalNeeded");
		return "ended";
	}

	/** Ends sign-in `token` at the Pi, as best it can; whether the Pi took it. */
	#end(token: string): Promise<boolean> {
		const accessToken = this.#secret?.grant?.accessToken;
		return signOut(this.#parts.kept.origin, { token, accessToken }, AbortSignal.timeout(TELL_MS));
	}

	#setStatus(status: RemotePiStatus): void {
		if (this.#closed || this.#status === status) return;
		this.#status = status;
		this.#parts.statusChanged(status);
	}
}

/** Waits until `work` settled, `ms` at most; `work` itself runs on. */
export async function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
	const { promise: late, resolve } = Promise.withResolvers<void>();
	const timer = setTimeout(resolve, ms);
	await Promise.race([Promise.allSettled([work]), late]);
	clearTimeout(timer);
}

/** `grant` renewed; `null` when the approval ended, `undefined` when Cloudflare didn't say. */
async function renewedOf(grant: AccessGrant): Promise<AccessGrant | null | undefined> {
	try {
		return await renew(grant);
	} catch (error) {
		if (!(error instanceof AccessError)) throw error;
		return error.reason === "refused" ? null : undefined;
	}
}
