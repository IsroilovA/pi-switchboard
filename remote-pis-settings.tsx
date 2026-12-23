// The remote Pis' Settings part: what the list is for, a row per Pi (its name, its address and how it stands; its ✎
// opens a sheet renaming it, its ✕ asks before removing it), under the row of one that needs it signing in again, and
// last a row adding one. Only an owner of this Pi may change anything (`owner.ts`): anyone else sees the list and no
// controls, an Admin too, and is told why. What a sign-in or a removal did is said under the list, and as the control pressed is gone by
// then, the focus moves on to a row.

import { IconButton, Stack } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	CloseIcon,
	ComputerIcon,
	ConfirmPopover,
	EditIcon,
	KeyIcon,
	RowHeading,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useMe,
	useMessages,
	useSheet,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import {
	REMOTE_PIS_MAX,
	type RemotePi,
	type RemotePiId,
	type RemotePiStatus,
	type RemotePisId,
	type RemotePisKind,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { type Manage, RemotePiSignIn } from "./remote-pi-sign-in.tsx";
import styles from "./remote-pis-settings.module.css";
import { RenameSheet } from "./rename-sheet.tsx";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["pis"] as const;

/** What was done last: a Pi signed in to, or one removed (`notTold`: it couldn't be told). */
type Outcome =
	| { readonly kind: "signedIn"; readonly pi: RemotePiId }
	| { readonly kind: "removed" | "notTold"; readonly name: string };

/** The Settings part: see the file's head. */
export function RemotePisSettings({
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof RemotePisKind, typeof SETTINGS_READ>) {
	const { pis } = held.data;
	const { t } = useMessages(messages);
	const me = useMe();
	const manage = readOnly || me?.kind !== "person" || !me.owner ? undefined : held.can.manage;
	const list = useRef<HTMLElement>(null);
	const [outcome, setOutcome] = useState<Outcome>();
	const signedIn = (pi: RemotePiId) => {
		setOutcome({ kind: "signedIn", pi });
		takeUpFocus(() => buttonOf(list.current, pi, "rename"));
	};
	const removed = (pi: RemotePi, told: boolean, ctx: Context) => {
		setOutcome({ kind: told ? "removed" : "notTold", name: pi.name });
		// Back closed the question meanwhile: the focus is the person's.
		if (ctx.abortSignal?.aborted === true) return;
		const next = pis[pis.findIndex((row) => row.pi === pi.pi) + 1];
		const target = next === undefined ? undefined : buttonOf(list.current, next.pi, "remove");
		(target ?? list.current)?.focus();
	};
	return (
		<Stack align="stretch" gap="small" data-remote-pis="">
			<RowNote>{t("help")}</RowNote>
			<section aria-label={t("remotePis")} ref={list} tabIndex={-1}>
				<RowHeading>{t("remotePis")}</RowHeading>
				{pis.length === 0 ? (
					<RowNote>{t("none")}</RowNote>
				) : (
					<RowList>
						{pis.map((pi) => (
							<RemotePiRow
								key={pi.pi}
								manage={manage}
								onRemoved={removed}
								onSignedIn={signedIn}
								pi={pi}
								thing={thing}
							/>
						))}
					</RowList>
				)}
			</section>
			{/* Always there: a screen reader says what changes in it, not what arrives with it. */}
			<Stack align="stretch" data-remote-pis-outcome={outcome?.kind} role="status">
				<OutcomeNote outcome={outcome} pis={pis} />
			</Stack>
			{manage === undefined ? (
				readOnly ? null : (
					<RowNote>{t("ownerOnly")}</RowNote>
				)
			) : pis.length >= REMOTE_PIS_MAX ? (
				<RowNote>{t("tooMany")}</RowNote>
			) : (
				<div data-remote-pis-add="">
					<RowNote>{t("addHelp")}</RowNote>
					<RemotePiSignIn Icon={AddIcon} label={t("add")} manage={manage} onSignedIn={signedIn} thing={thing} />
				</div>
			)}
		</Stack>
	);
}

/** What was done last, in words; nothing for a sign-in to a Pi no longer listed. */
function OutcomeNote({ outcome, pis }: { readonly outcome: Outcome | undefined; readonly pis: readonly RemotePi[] }) {
	const { t } = useMessages(messages);
	switch (outcome?.kind) {
		case undefined:
			return null;
		case "signedIn": {
			const pi = pis.find((row) => row.pi === outcome.pi);
			return pi === undefined ? null : <RowNote>{t("signedIn", pi.name)}</RowNote>;
		}
		case "removed":
			return <RowNote>{t("removed", outcome.name)}</RowNote>;
		case "notTold":
			return <RowNote>{t("stillSignedIn", outcome.name)}</RowNote>;
	}
}

/** A listed Pi's row and, under it, its sign-in while it needs one: see the file's head. */
function RemotePiRow({
	pi,
	thing,
	manage,
	onSignedIn,
	onRemoved,
}: {
	readonly pi: RemotePi;
	readonly thing: RemotePisId;
	readonly manage: Manage | undefined;
	readonly onSignedIn: (pi: RemotePiId) => void;
	readonly onRemoved: (pi: RemotePi, told: boolean, ctx: Context) => void;
}) {
	const { t } = useMessages(messages);
	const ask = useSignInAsk(pi.status);
	return (
		<>
			<ValueRow
				control={manage === undefined ? undefined : <RowActs manage={manage} onRemoved={onRemoved} pi={pi} />}
				data={{ "data-remote-pi": pi.pi, "data-remote-pi-status": pi.status }}
				description={<span className={styles.state}>{`${pi.address} · ${t(pi.status)}`}</span>}
				Icon={ComputerIcon}
				label={pi.name}
			/>
			{manage === undefined || ask === undefined ? null : (
				<li aria-label={pi.name} className={styles.signIn} data-remote-pi-sign-in={pi.pi}>
					<RemotePiSignIn
						Icon={KeyIcon}
						label={t(ask)}
						manage={manage}
						onSignedIn={onSignedIn}
						pi={pi.pi}
						thing={thing}
					/>
				</li>
			)}
		</>
	);
}

/** The press of the sign-in each status asks for; none: it asks for none. */
const ASKS: Partial<Record<RemotePiStatus, "signInAgain" | "approve">> = {
	signedOut: "signInAgain",
	approvalNeeded: "approve",
};

/**
 * The press of the sign-in a Pi standing at `status` asks for. One not reached keeps the last: taking the form away
 * would cancel a sign-in under way for a moment without a connection.
 */
function useSignInAsk(status: RemotePiStatus): "signInAgain" | "approve" | undefined {
	const [ask, setAsk] = useState(ASKS[status]);
	if (status === "offline" || ask === ASKS[status]) return ask;
	setAsk(ASKS[status]);
	return ASKS[status];
}

/** A row's acts, at its end: renaming the Pi and removing it. */
function RowActs({
	pi,
	manage,
	onRemoved,
}: {
	readonly pi: RemotePi;
	readonly manage: Manage;
	readonly onRemoved: (pi: RemotePi, told: boolean, ctx: Context) => void;
}) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const rename = useRef<HTMLButtonElement>(null);
	return (
		<Stack direction="row" gap="xxSmall">
			<IconButton
				aria-label={t("rename", pi.name)}
				data-remote-pi-act="rename"
				// The sheet's field takes the focus as it is drawn, so the frame doesn't know what to give it back to.
				onClick={() => sheet.open("rename", { ended: () => takeUpFocus(() => rename.current) })}
				ref={rename}
			>
				<EditIcon />
			</IconButton>
			<ConfirmPopover
				act={t("removeAct")}
				data={{ "data-remote-pi-removing": pi.pi }}
				onConfirm={async (ctx) => onRemoved(pi, await manage.remove({ pi: pi.pi }, ctx), ctx)}
				text={t("removeText")}
				title={t("removeTitle", pi.name)}
				trigger={
					<IconButton aria-label={t("remove", pi.name)} data-remote-pi-act="remove" semantic="negative">
						<CloseIcon />
					</IconButton>
				}
			/>
			{sheet.isOpen("rename") ? <RenameSheet close={sheet.close} manage={manage} pi={pi} /> : null}
		</Stack>
	);
}

/** The button of `pi`'s row in `list` for `act`, while the row is there. */
function buttonOf(list: HTMLElement | null, pi: RemotePiId, act: "rename" | "remove"): HTMLElement | null {
	return list?.querySelector<HTMLElement>(`[data-remote-pi="${pi}"] [data-remote-pi-act="${act}"]`) ?? null;
}

/** Once what had the focus is gone and the page drawn: focuses `target`, unless the person moved the focus since. */
function takeUpFocus(target: () => HTMLElement | null): void {
	requestAnimationFrame(() => {
		const next = target();
		// The focus lost is on the page's body, or on a dialog around this part.
		if (next !== null && document.activeElement?.contains(next)) next.focus();
	});
}
