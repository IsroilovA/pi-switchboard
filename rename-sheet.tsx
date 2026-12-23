// The sheet renaming a remote Pi (`RenameSheet`): the name it has here, in the Mac app's switcher too. Nothing changes
// until Save or Enter.

import { Button, Field, Form, Input, Stack } from "@earendil-works/elanor-react";
import { ErrorLine, SheetFrame, useAction, useMessages, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import { SettingsDetailSheet } from "@earendil-works/pi-roam/v1/web/things";
import { useState } from "react";
import { REMOTE_PI_NAME_MAX, type RemotePi } from "./contract.ts";
import { messages } from "./messages.ts";
import type { Manage } from "./remote-pi-sign-in.tsx";

/** The sheet renaming `pi`; `close` leaves it. */
export function RenameSheet({
	pi: { pi, name },
	manage,
	close,
}: {
	readonly pi: RemotePi;
	readonly manage: Manage;
	readonly close: () => void;
}) {
	const { t } = useMessages(messages);
	const Frame = useNarrowViewport() ? SettingsDetailSheet : SheetFrame;
	const action = useAction(manage);
	const [draft, setDraft] = useState(name);
	const next = draft.trim();
	const unchanged = next === "" || next === name;
	const save = async () => {
		if (unchanged || action.pending) return;
		const result = await action.run((ctx) => manage.rename({ pi, name: next }, ctx));
		if (result.kind === "done") close();
	};
	return (
		<Frame
			title={t("rename", name)}
			onClose={() => {
				if (!action.pending) close();
			}}
		>
			<Form onFormSubmit={() => void save()}>
				<Stack align="stretch" gap="medium">
					<Field.Root name="name">
						<Field.Label>{t("name")}</Field.Label>
						<Input
							autoFocus
							autoComplete="off"
							maxLength={REMOTE_PI_NAME_MAX}
							readOnly={action.pending}
							value={draft}
							onChange={(event) => setDraft(event.currentTarget.value)}
						/>
						<ErrorLine text={action.error} />
					</Field.Root>
					<Stack align="end">
						<Stack direction="row" gap="small">
							<Button hierarchy="secondary" disabled={action.pending} onClick={close}>
								{t("cancel")}
							</Button>
							<Button type="submit" pending={action.pending} disabled={unchanged}>
								{t("save")}
							</Button>
						</Stack>
					</Stack>
				</Stack>
			</Form>
		</Frame>
	);
}
