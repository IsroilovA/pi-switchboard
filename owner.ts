// The owner rule: a remote Pi opens as its owner's own sign-in, so only an owner of this Pi signs in to one, renames it
// or removes it. An Admin holds Manage and need not be an owner, which the rungs can't express: checked at each method.

import {
	type Caller,
	type Ctx,
	callerKeyOf,
	forbidden,
	type PersonId,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { OwnerAccess } from "@earendil-works/pi-roam/v1/server";
import { messages } from "./messages.ts";

/** `caller` as the owner it must be: their person id; refused for anyone else. */
export async function ownerOf(caller: Caller, ctx: Ctx<PiRoamPrincipal>): Promise<PersonId> {
	if (caller.kind === "person") {
		const access = await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) });
		if (access.owner.value) return caller.person;
	}
	throw forbidden("switchboard: only an owner manages the remote Pis", { message: messages.message("ownerOnly") });
}
