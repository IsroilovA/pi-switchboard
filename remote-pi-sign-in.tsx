// Signing in to a remote Pi from the Settings part (`RemotePiSignIn`): Auth's form in place, its press a row, its steps
// under it. One form adds a Pi, and each listed Pi that needs it has one of its own. A person has one sign-in at a time:
// starting one ends another form's, which goes back to its press.

import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { type Access, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { SignInForm, SignInResume } from "@earendil-works/pi-roam/v1/web/auth";
import type { ComponentType } from "react";
import { REMOTE_PI_FLOW, type RemotePiId, type RemotePisId, type RemotePisKind, signInTarget } from "./contract.ts";
import { messages } from "./messages.ts";

/** The remote Pis as Manage gives them. */
export type Manage = Access<typeof RemotePisKind.contract, "manage">;

/** The sign-in to `pi`, or to a Pi not listed yet; `onSignedIn` gets the Pi's id once its sign-in is kept. */
export function RemotePiSignIn({
	thing,
	manage,
	pi,
	label,
	Icon,
	onSignedIn,
}: {
	readonly thing: RemotePisId;
	readonly manage: Manage;
	readonly pi?: RemotePiId;
	readonly label: string;
	readonly Icon: ComponentType;
	readonly onSignedIn: (pi: RemotePiId) => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const keep = async (attempt: AttemptId) => {
		const result = await action.run((ctx) => manage.signIn({ attempt }, ctx));
		if (result.kind === "done") onSignedIn(result.value);
	};
	return (
		// Only the sign-in pressed here: with two pages open, both would else keep the same one, and add the Pi twice.
		<SignInResume value="started-here">
			<SignInForm
				flow={REMOTE_PI_FLOW}
				forThing={{
					thing,
					target: signInTarget(pi),
					start: (method, ctx) => manage.startSignIn(pi === undefined ? { method } : { method, pi }, ctx),
				}}
				Icon={Icon}
				label={label}
				// Whose page the form offers to open: the only one a sign-in here opens is Cloudflare's.
				name={t("cloudflare")}
				onDone={(attempt) => void keep(attempt)}
				press="row"
			/>
			<ErrorLine text={action.error} />
		</SignInResume>
	);
}
