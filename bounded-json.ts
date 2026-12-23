// Reading what an untrusted address answered (a remote Pi, Cloudflare in front of it): JSON, and only so much of it.

/** The most an answer may hold once decompressed: a sign-in or a grant is a few KB. */
const MAX_BYTES = 64 * 1024;

/** The JSON object `answer` holds; `undefined` for anything else, for more than 64 KB and for an answer that broke off. */
export async function boundedJson(answer: Response): Promise<Readonly<Record<string, unknown>> | undefined> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		// `Response.json` has no limit, and a few hundred bytes can decompress to gigabytes. Leaving this loop cancels the
		// body, so the rest is neither received nor decompressed.
		for await (const chunk of answer.body ?? []) {
			size += chunk.byteLength;
			if (size > MAX_BYTES) return undefined;
			chunks.push(chunk);
		}
		const value: unknown = JSON.parse(Buffer.concat(chunks).toString());
		// An object: its fields are unknown until each is checked.
		return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}
