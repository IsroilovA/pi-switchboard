// The remote Pis on the real page (`web.tsx`), in a browser on the real server, against a stand-in for a remote Pi: from
// Global Settings the owner opens them, adds a Pi by its link, renames it and removes it, at both widths. What the part
// draws in each state: `remote-pis-settings.test.tsx`. Skipped without `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	SHOTS,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { RemotePisKind } from "../contract.ts";
import { pluginCopy } from "./support/plugin-copy.ts";
import { StandInPi } from "./support/stand-in-pi.ts";

const PRESS = "[data-remote-pis-add] [data-providers-start]";
const LINK = '[data-remote-pis-add] input[type="password"]';
const RENAME = '[data-remote-pi-act="rename"]';
const REMOVE = '[data-remote-pi-act="remove"]';

describe("the remote Pis in Global Settings", { skip: BROWSER_SKIP }, () => {
	for (const [width, viewport] of [
		["desktop", DESKTOP],
		["phone", PHONE],
	] as const) {
		it(`adds a Pi by its link, renames it and removes it (${width})`, async (t) => {
			const folder = await mkdtemp(join(tmpdir(), "switchboard-page-"));
			t.after(() => rm(folder, { recursive: true, force: true }));
			const remote = await StandInPi.start();
			t.after(() => remote.down());
			const page = await openPage({ plugins: [await pluginCopy(folder)], as: owner, viewport }, context);
			t.after(() => page.close(context));
			const { browser } = page;
			/** Waits until the element `selector` names has the focus. */
			const focused = (selector: string) =>
				browser.wait(`document.activeElement?.matches(${JSON.stringify(selector)}) === true`);
			const one = await page.server.host.get(OneThing, { kind: RemotePisKind.name }, context);
			const thing = await until(one.thing, (id) => id !== "", within("the remote Pis", context));
			const { pi } = await thingsStore(page.server.host, context);
			await page.open(`/w/${pi}/settings`);
			await browser.settled(`[data-things-row="${thing}"]`);
			await browser.click(`[data-things-row="${thing}"]`);
			await browser.settled(PRESS);
			await browser.click(PRESS);
			await browser.settled(LINK);
			await browser.type(LINK, remote.signInLink());
			await browser.enter();
			await browser.settled('[data-remote-pi-status="online"]');
			await focused(RENAME);
			await browser.screenshot(join(SHOTS, `remote-pis-${width}.png`));
			await browser.click(RENAME);
			await browser.settled('input[name="name"]');
			await browser.evaluate(`document.querySelector('input[name="name"]').select()`);
			await browser.call("Input.insertText", { text: "Office" });
			await browser.screenshot(join(SHOTS, `remote-pis-rename-${width}.png`));
			await browser.enter();
			await focused('[aria-label="Rename Office"]');
			await browser.click(REMOVE);
			await browser.settled("[data-things-confirm-go]");
			await browser.click("[data-things-confirm-go]");
			await browser.wait(`document.querySelector('[data-remote-pis-outcome="removed"]') !== null`);
			await focused("[data-remote-pis] section");
			assert.equal(remote.signIns.size, 0, "its sign-in ended there too");
			assert.deepEqual(browser.errors, []);
		});
	}
});
