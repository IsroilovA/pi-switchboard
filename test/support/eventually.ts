// Waiting in a test on an effect nothing announces.

/** Waits until `probe` answers something other than `false` or `undefined`, for 10 s at most; answers it. */
export async function eventually<T>(what: string, probe: () => T | Promise<T>): Promise<Exclude<T, false | undefined>> {
	const ends = Date.now() + 10_000;
	for (;;) {
		const found = await probe();
		// Exactly what the condition leaves out.
		if (found !== undefined && found !== false) return found as Exclude<T, false | undefined>;
		if (Date.now() > ends) throw new Error(`waited 10 s for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}
