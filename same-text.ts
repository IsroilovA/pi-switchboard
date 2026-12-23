// Comparing a secret with what a request brought.

import { createHash, timingSafeEqual } from "node:crypto";

/** Whether two texts are equal, in a time that says nothing of where they differ. */
export function sameText(a: string, b: string): boolean {
	return timingSafeEqual(digest(a), digest(b));
}

function digest(text: string): Buffer {
	return createHash("sha256").update(text).digest();
}
