// The server facet: the remote Pis' store and connections, the sign-in flow, the Mac app's commands, and the thing its
// owner manages them with.

import { contribute, defineFacet, type JsonValue } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CredentialFlows, CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { REMOTE_PI_FLOW, RemotePisKind, signInTarget } from "./contract.ts";
import type { RemotePiCredential } from "./credential.ts";
import { ownerOf } from "./owner.ts";
import { switchboardPlugin } from "./plugin.ts";
import { RemotePis, serveRemotePis } from "./remote-pis.ts";
import { type RemotePiTarget, remotePiSignInFlow } from "./sign-in-flow.ts";
import { serveStore } from "./store.ts";
import { serveSwitcher } from "./switcher.ts";

export default defineFacet((host) => {
	serveStore(host);
	serveRemotePis(host);
	serveSwitcher(host);
	contribute(host, switchboardPlugin.id("sign-in"), (self) => {
		self.contribute(CredentialFlows, [remotePiSignInFlow]);
	});
	thingServer(host, RemotePisKind, {
		implement: ({ thing, caller, self }) => {
			const remotePis = self.get(RemotePis, {});
			return {
				pis: () => remotePis.pis,
				startSignIn: async ({ method, pi }, ctx) => {
					const person = await ownerOf(caller, ctx);
					const target: RemotePiTarget = pi === undefined ? {} : { pi };
					const signIns = await ctx.get(CredentialSignIns, { person });
					return signIns.start(
						{ flow: REMOTE_PI_FLOW, method, thing, target: { key: signInTarget(pi), value: target } },
						ctx,
					);
				},
				signIn: async ({ attempt }, ctx) => {
					const person = await ownerOf(caller, ctx);
					const signIns = await ctx.get(CredentialSignIns, { person });
					const { credential } = await signIns.adopt({ attempt, flow: REMOTE_PI_FLOW, thing }, ctx);
					// What this plugin's own flow answered, held on the server since; `adopt` checks it against its schema.
					return remotePis.adopt({ credential: credential as JsonValue as RemotePiCredential }, ctx);
				},
				rename: async (args, ctx) => {
					await ownerOf(caller, ctx);
					return remotePis.rename(args, ctx);
				},
				remove: async (args, ctx) => {
					await ownerOf(caller, ctx);
					return remotePis.remove(args, ctx);
				},
			};
		},
	});
});
