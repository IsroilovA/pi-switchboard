// The Mac app's Pi switcher, answered from the remote Pis: the two commands it asks this Pi for (`mac-app.ts`), which
// are otherwise the Radius plugin's.
//
// Of two commands with one name Pi takes the first by plugin name and reports the other. An installed plugin's name
// starts with where it came from (`dir-`, `git-` or `npm-`), one in the owner's plugins folder is the folder's
// (`pi-roam-switchboard`): each sorts before `radius`, so these answer while this plugin is on.

import {
	checkValue,
	contribute,
	type FacetHost,
	invalid,
	type JsonValue,
	type PiRoamPrincipal,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { ServerCommands } from "@earendil-works/pi-roam/v1/server";
import type { RemotePiStatus } from "./contract.ts";
import { type AppStatus, LIST_COMMAND, type ListAnswer, OPEN_COMMAND, type OpenAnswer, OpenArgs } from "./mac-app.ts";
import { messages } from "./messages.ts";
import { switchboardPlugin } from "./plugin.ts";
import { RemotePis } from "./remote-pis.ts";

/** Contributes the commands on `host`: one object per command, as a registry takes one contribution per object. */
export function serveSwitcher(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, switchboardPlugin.id("switcher-list"), (self) => {
		const remotePis = self.get(RemotePis, {});
		self.contribute(ServerCommands, {
			name: LIST_COMMAND,
			run: async (context): Promise<ListAnswer> => {
				const pis = await remotePis.list({}, context);
				return {
					kind: "pis",
					gateway: GATEWAY,
					// In English: a command isn't told the app's language.
					organization: { id: ORGANIZATION, name: messages("remotePis") },
					pis: pis.map(({ pi, name, status }) => ({
						server: pi,
						name,
						status: APP_STATUS[status],
						hostBridge: true,
					})),
				};
			},
		});
	});
	contribute(host, switchboardPlugin.id("switcher-open"), (self) => {
		const remotePis = self.get(RemotePis, {});
		self.contribute(ServerCommands, {
			name: OPEN_COMMAND,
			run: async (context, args): Promise<OpenAnswer> => {
				const url = await remotePis.open({ pi: checked(args).server }, context);
				return url === null ? { kind: "notFound" } : { kind: "grant", url };
			},
		});
	});
}

/** The account the app takes the remote Pis for, never asked anything: part of each one's name there, so it stays. */
const GATEWAY = "https://switchboard.invalid";
const ORGANIZATION = "switchboard";

/** How the app shows each status: only an online Pi can open now. */
const APP_STATUS: Readonly<Record<RemotePiStatus, AppStatus>> = {
	checking: "unknown",
	online: "online",
	offline: "offline",
	signedOut: "offline",
	approvalNeeded: "offline",
	browserOnly: "offline",
};

/** `radius-open`'s `args` as `OpenArgs` says, refused otherwise (a trust boundary: the socket's arguments). */
function checked(args: JsonValue | undefined): Static<typeof OpenArgs> {
	const wrong = checkValue(OpenArgs, args);
	if (wrong !== undefined) throw invalid("args", `${OPEN_COMMAND}: ${wrong}`);
	// Checked against `OpenArgs` just now.
	return args as Static<typeof OpenArgs>;
}
