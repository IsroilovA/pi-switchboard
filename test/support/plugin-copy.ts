// The plugin's own files, copied for a test's server. Pi Roam refuses the project's own folder ("overlaps plugin"), as its
// `node_modules` holds Pi Roam's built-in plugins.

import { cp, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The plugin's folder. */
export const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Copies the plugin into `folder`; the copy's path. */
export async function pluginCopy(folder: string): Promise<string> {
	const copy = join(folder, "pi-roam-switchboard");
	for (const entry of await readdir(ROOT, { withFileTypes: true })) {
		if (entry.isFile()) await cp(join(ROOT, entry.name), join(copy, entry.name));
	}
	// Beside the copy, not in it: imports resolve, and discovery finds this plugin alone.
	await symlink(join(ROOT, "node_modules"), join(folder, "node_modules"), "dir");
	return copy;
}
