// A remote Pi's connection against a stand-in Pi, its store a value in memory: how the Pi is found to stand, renewing
// Cloudflare Access's grant (a refresh token is taken once), signing in again, and its end.

import assert from "node:assert/strict";
import { Server } from "node:http";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { RemotePiId, RemotePiStatus } from "../contract.ts";
import type { AccessGrant, RemotePiSecret } from "../credential.ts";
import { PiConnection, settledWithin } from "../pi-connection.ts";
import { eventually } from "./support/eventually.ts";
import { StandInPi } from "./support/stand-in-pi.ts";

const SIGNED_IN = "/_pi-roam/signed-in";
const TOKENS = "/oauth/token";

let pi: StandInPi;
let kept: Kept;
let connections: PiConnection[];
/** What lets go of the answers held. */
const holds: (() => void)[] = [];

beforeEach(async () => {
	pi = await StandInPi.start();
	kept = new Kept();
	connections = [];
});

afterEach(async () => {
	// A case that failed may have left some.
	for (const release of holds.splice(0)) release();
	await Promise.all(connections.map((connection) => connection.close()));
	await pi.down();
});

describe("the start", () => {
	it("opens the Pi at a gateway whose port is kept", async () => {
		const connection = connect(signedIn());
		await connection.check();
		assert.equal(connection.status, "online");
		assert.equal((await visit(connection)).status, 200);
		assert.deepEqual(kept.ports, [Number(new URL((await connection.pass())!).port)]);
	});

	it("tries again at the next check what failed", async () => {
		const connection = connect(signedIn());
		kept.failing = true;
		await connection.check();
		assert.equal(connection.status, "offline");
		assert.equal(await connection.pass(), null);
		kept.failing = false;
		await connection.check();
		assert.equal(connection.status, "online");
	});

	it("keeps the gateway's port at a later check when it couldn't at first", async () => {
		kept.read = async () => kept.secret;
		const connection = connect(signedIn());
		kept.failing = true;
		await connection.check();
		assert.equal(connection.status, "online");
		assert.deepEqual(kept.ports, []);
		kept.failing = false;
		await connection.check();
		assert.equal(kept.ports.length, 1);
	});

	it("is never online without its gateway", async (t) => {
		const connection = connect(signedIn());
		const listen = t.mock.method(Server.prototype, "listen", function (this: Server) {
			queueMicrotask(() => this.emit("error", new Error("no port")));
			return this;
		});
		await connection.check();
		assert.equal(connection.status, "offline");
		listen.mock.restore();
		await connection.check();
		assert.equal(connection.status, "online");
	});

	it("closes a gateway that finished opening after the connection's end", async (t) => {
		const connection = connect(signedIn());
		const { listen } = Server.prototype;
		const release = Promise.withResolvers<void>();
		const servers: Server[] = [];
		t.mock.method(Server.prototype, "listen", function (this: Server, ...args: Parameters<Server["listen"]>) {
			servers.push(this);
			void release.promise.then(() => listen.apply(this, args));
			return this;
		});
		void connection.check();
		await eventually("the gateway opening", () => servers.length === 1);
		const closed = connection.close();
		release.resolve();
		await closed;
		assert.equal(servers[0]!.listening, false);
		assert.equal(await connection.pass(), null);
	});
});

describe("how the Pi stands", () => {
	it("follows the Pi from any status and back", async () => {
		const connection = connect(signedIn());
		const found = async () => {
			await connection.check();
			return connection.status;
		};
		assert.equal(await found(), "online");
		pi.signIns.clear();
		assert.equal(await found(), "signedOut");
		assert.equal(await connection.pass(), null);
		pi.signIns.add("ann.1");
		assert.equal(await found(), "online");
		await pi.down();
		assert.equal(await found(), "offline");
		await pi.up();
		assert.equal(await found(), "online");
		pi.broken = 502;
		assert.equal(await found(), "offline");
		pi.broken = undefined;
		pi.front = "browserOnly";
		assert.equal(await found(), "browserOnly");
		pi.front = "managedOAuth";
		assert.equal(await found(), "approvalNeeded");
		assert.equal(await connection.pass(), null);
		pi.front = "open";
		assert.equal(await found(), "online");
	});

	it("comes back by itself once a secret that couldn't be read can be", async () => {
		const connection = connect(null);
		await connection.check();
		assert.equal(connection.status, "signedOut");
		kept.secret = signedIn();
		await connection.check();
		assert.equal(connection.status, "online");
	});

	it("is signed out while the secret can't be read, until a sign-in brings a new one", async () => {
		const connection = connect(null);
		await connection.check();
		assert.equal(connection.status, "signedOut");
		assert.deepEqual(await connection.signInNeeds(), { origin: pi.origin, needs: "link", accessToken: null });
		pi.signIns.add("ann.2");
		await connection.signedIn("ann.2", null);
		await eventually("online", () => connection.status === "online");
		assert.equal(kept.secret?.token, "ann.2");
		assert.equal(Buffer.from(kept.secret!.key, "base64url").length, 32);
		assert.equal((await visit(connection)).status, 200);
	});
});

describe("renewing Cloudflare's access", () => {
	it("renews once for everyone, before the access ends", async () => {
		const connection = connect(behindAccess({ endsIn: 60_000 }));
		const hold = held(TOKENS);
		const passes = Array.from({ length: 5 }, () => connection.pass());
		await asked(TOKENS);
		hold();
		for (const pass of await Promise.all(passes)) assert.notEqual(pass, null);
		await connection.check();
		assert.equal(connection.status, "online");
		assert.deepEqual([...pi.refreshes], [["refresh-1", 1]]);
		assert.notEqual(kept.refreshToken, "refresh-1");
	});

	it("lets no request wait while the access still works", async () => {
		const connection = connect(behindAccess({ endsIn: 60_000 }));
		pi.accessTokens.add("access-1");
		const release = held(TOKENS);
		// The check itself waits; a request that needs no more than the token it has doesn't.
		void connection.check();
		await asked(TOKENS);
		assert.notEqual(await connection.pass(), null);
		release();
	});

	it("keeps the renewed grant when requests with the old one are refused late", async () => {
		const connection = connect(behindAccess());
		await connection.check();
		const cookie = await cookieOf(connection);
		const during = held("/during");
		const after = held("/after");
		const late = [get(cookie, "/during"), get(cookie, "/after")];
		await asked("/during");
		await asked("/after");

		const renewal = held(TOKENS);
		pi.endAccess();
		// Refused at once, or waiting for the renewal: never a second renewal.
		const refused = Array.from({ length: 5 }, () => get(cookie, "/"));
		await asked(TOKENS);
		during();
		assert.equal((await late[0]!).status, 503);
		renewal();
		await eventually("the renewed grant", () => kept.refreshToken !== "refresh-1");
		assert.equal((await get(cookie, "/")).status, 200);
		after();
		assert.equal((await late[1]!).status, 503);
		assert.equal((await get(cookie, "/")).status, 200);
		await Promise.all(refused);
		await connection.check();

		assert.deepEqual([...pi.refreshes], [["refresh-1", 1]]);
		assert.ok(pi.accessTokens.has(kept.secret!.grant!.accessToken));
		assert.ok(!kept.statuses.includes("approvalNeeded"));
		assert.equal(connection.status, "online");
	});

	it("asks for the person when Cloudflare refuses the renewed access too", async () => {
		const connection = connect(behindAccess());
		await connection.check();
		const cookie = await cookieOf(connection);
		pi.endAccess();
		pi.accessTokens.add = () => pi.accessTokens;
		await get(cookie, "/");
		await eventually("the need to approve", () => connection.status === "approvalNeeded");
		assert.equal((await get(cookie, "/")).status, 503);
		assert.deepEqual([...pi.refreshes.values()], [1]);
	});

	it("asks for the person when the approval ended, and works again once they approved", async () => {
		pi.refreshes.set("refresh-1", 1);
		const connection = connect(behindAccess({ endsIn: -1 }));
		await connection.check();
		assert.equal(connection.status, "approvalNeeded");
		assert.equal((await connection.signInNeeds()).needs, "approval");
		assert.equal(kept.refreshToken, undefined);
		await connection.check();
		assert.equal(pi.refreshes.get("refresh-1"), 2);

		await connection.approved(grant("access-2", "refresh-2"));
		await eventually("online", () => connection.status === "online");
		assert.equal(kept.refreshToken, "refresh-2");
		assert.equal(kept.secret?.token, "ann.1");
	});

	it("doesn't ask for the person when Cloudflare can't be reached for a moment", async () => {
		const team = await StandInPi.start();
		try {
			team.front = "managedOAuth";
			pi.accessTokens.has = (token) => team.accessTokens.has(token);
			const secret = behindAccess({ endsIn: -1 });
			const connection = connect({ ...secret, grant: { ...secret.grant!, tokenEndpoint: team.origin + TOKENS } });
			await team.down();
			await connection.check();
			assert.equal(connection.status, "offline");
			assert.equal(kept.refreshToken, "refresh-1");
			await team.up();
			await connection.check();
			assert.equal(connection.status, "online");
		} finally {
			await team.down();
		}
	});
});

describe("signing in again", () => {
	it("keeps the grant renewed meanwhile when the sign-in brings none", async () => {
		const connection = connect(behindAccess());
		await connection.check();
		const hold = held(TOKENS);
		pi.endAccess();
		void connection.check();
		await asked(TOKENS);
		pi.signIns.add("ann.2");
		await connection.signedIn("ann.2", null);
		hold();
		await eventually("the renewed grant", () => kept.refreshToken !== "refresh-1");
		await eventually("online", () => connection.status === "online");
		assert.equal(kept.secret?.token, "ann.2");

		const renewed = kept.secret!.grant;
		pi.signIns.add("ann.3");
		await connection.signedIn("ann.3", null);
		assert.deepEqual(kept.secret?.grant, renewed);
		assert.equal(kept.secret?.token, "ann.3");
	});

	it("looks how the Pi stands afresh, whatever a check under way finds", async () => {
		const connection = connect(signedIn());
		await connection.check();
		pi.signIns.clear();
		const hold = held(SIGNED_IN);
		const old = connection.check();
		await asked(SIGNED_IN, 2);
		pi.holds.delete(SIGNED_IN);
		pi.signIns.add("ann.2");
		await connection.signedIn("ann.2", null);
		await eventually("online", () => connection.status === "online");
		hold();
		await old;
		assert.equal(connection.status, "online");
		assert.ok(!kept.statuses.includes("signedOut"));
	});

	it("ends the sign-in before at the Pi, once the new one is saved", async () => {
		const connection = connect(signedIn());
		await connection.check();
		pi.signIns.add("ann.2");
		kept.failing = true;
		await connection.signedIn("ann.2", null);
		await connection.check();
		// The new one works, while a restart would still find the one before in the vault.
		assert.equal(connection.status, "online");
		assert.ok(pi.signIns.has("ann.1"));
		kept.failing = false;
		await connection.check();
		await eventually("the end of the one before", () => !pi.signIns.has("ann.1"));
		assert.equal(kept.secret?.token, "ann.2");
		assert.ok(pi.signIns.has("ann.2"));
	});
});

describe("the end", () => {
	it("waits for a renewal under way and saves the grant it brought", async () => {
		const connection = connect(behindAccess({ endsIn: 60_000 }));
		const hold = held(TOKENS);
		void connection.check();
		await asked(TOKENS);
		const statuses = kept.statuses.length;
		let closed = false;
		const closing = connection.close().then(() => {
			closed = true;
		});
		await connection.check();
		assert.equal(closed, false);
		hold();
		await closing;
		assert.ok(pi.accessTokens.has(kept.secret!.grant!.accessToken));
		assert.deepEqual([...pi.refreshes], [["refresh-1", 1]]);
		assert.equal(kept.statuses.length, statuses);
	});

	it("saves a renewed grant at the next check, or at its end, when the vault failed for a while", async () => {
		for (const later of ["check", "close"] as const) {
			const connection = connect(behindAccess({ endsIn: 60_000 }));
			pi.refreshes.clear();
			await connection.check();
			pi.endAccess();
			const before = kept.refreshToken;
			kept.failing = true;
			// Turned away, it renews; the save fails.
			await connection.check();
			assert.equal(connection.status, "online");
			assert.equal(kept.refreshToken, before);
			kept.failing = false;
			await connection[later]();
			await eventually("the save", () => kept.refreshToken !== before);
			await connection.close();
		}
	});

	it("doesn't wait forever", async () => {
		await settledWithin(new Promise(() => {}), 10);
		await settledWithin(Promise.reject(new Error("failed")), 60_000);
	});

	it("tells the Pi that the sign-in ends, and says whether it took it", async () => {
		const connection = connect(signedIn());
		await connection.check();
		await connection.close();
		assert.equal(await connection.signOut(), true);
		assert.equal(pi.signIns.size, 0);
		assert.equal(await connection.signOut(), false);
		assert.equal(await connect(null).signOut(), false);
	});

	it("tells the Pi through Cloudflare with an access that ended, renewed for it", async () => {
		const connection = connect(behindAccess({ endsIn: -1 }));
		pi.endAccess();
		await connection.remember();
		await connection.close();
		assert.equal(await connection.signOut(), true);
		assert.equal(pi.signIns.size, 0);
	});
});

/** What a connection keeps, in memory. */
class Kept {
	secret: RemotePiSecret | null = null;
	/** The vault fails for now. */
	failing = false;
	readonly ports: number[] = [];
	readonly statuses: RemotePiStatus[] = [];

	/** The kept grant's. */
	get refreshToken(): string | null | undefined {
		return this.secret?.grant?.refreshToken;
	}

	read = async (): Promise<RemotePiSecret | null> => {
		if (this.failing) throw new Error("the vault fails");
		return this.secret;
	};

	keep = async (secret: RemotePiSecret): Promise<void> => {
		if (this.failing) throw new Error("the vault fails");
		this.secret = secret;
	};
}

/** A connection to the stand-in with `secret` kept. */
function connect(secret: RemotePiSecret | null): PiConnection {
	kept.secret = secret;
	const connection = new PiConnection({
		kept: { pi: "pi-1" as RemotePiId, name: "Pi", origin: pi.origin, port: null },
		readSecret: kept.read,
		keepSecret: kept.keep,
		keepPort: async (port) => {
			if (kept.failing) throw new Error("the store fails");
			kept.ports.push(port);
		},
		statusChanged: (status) => void kept.statuses.push(status),
		failed: () => {},
	});
	connections.push(connection);
	return connection;
}

/** The secret of a sign-in the stand-in takes. */
function signedIn(): RemotePiSecret {
	pi.signIns.add("ann.1");
	return { token: "ann.1", grant: null, key: Buffer.alloc(32, 1).toString("base64url") };
}

/** `signedIn` behind Cloudflare Access, with a grant that ends in `endsIn` ms. */
function behindAccess({ endsIn = 600_000 }: { readonly endsIn?: number } = {}): RemotePiSecret {
	pi.front = "managedOAuth";
	const expiresAt = Date.now() + endsIn;
	return { ...signedIn(), grant: { ...grant("access-1", "refresh-1"), renewAt: expiresAt - 120_000, expiresAt } };
}

/** A grant Cloudflare takes now. */
function grant(accessToken: string, refreshToken: string): AccessGrant {
	pi.accessTokens.add(accessToken);
	return {
		accessToken,
		refreshToken,
		renewAt: Date.now() + 480_000,
		expiresAt: Date.now() + 600_000,
		clientId: "client",
		tokenEndpoint: pi.origin + TOKENS,
		resource: pi.origin,
	};
}

/** Holds the stand-in's answers at `path`; answers what lets them go. */
function held(path: string): () => void {
	const { promise, resolve } = Promise.withResolvers<void>();
	pi.holds.set(path, promise);
	holds.push(resolve);
	return resolve;
}

/** Waits until the stand-in was asked at `path` that many times. */
async function asked(path: string, times = 1): Promise<void> {
	await eventually(`${times} at ${path}`, () => pi.asked.filter((each) => each.path === path).length >= times);
}

/** A page's cookie at the connection's gateway, and the gateway's origin. */
async function cookieOf(connection: PiConnection): Promise<{ readonly origin: string; readonly cookie: string }> {
	const pass = await connection.pass();
	assert.notEqual(pass, null);
	const { headers } = await fetch(pass!);
	return { origin: new URL(pass!).origin, cookie: headers.getSetCookie()[0]!.split(";")[0]! };
}

function get({ origin, cookie }: Awaited<ReturnType<typeof cookieOf>>, path: string): Promise<Response> {
	return fetch(origin + path, { headers: { cookie } });
}

/** Opens the Pi's page as the app does. */
async function visit(connection: PiConnection): Promise<Response> {
	return get(await cookieOf(connection), "/");
}
