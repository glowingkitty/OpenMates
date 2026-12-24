/** The page an answer names as its source, read from the chat's own words and embeds. */

/** The page an answer rests on. */
export interface AnswerSource {
	url: string;
	/** Site name as people know it, e.g. `esa.int`. */
	name: string;
}

/** A page linked in the words, or an embed the words point to. */
const NAMED = /\]\((?:embed:([^)\s]+)|(https?:\/\/[^)\s]+))\)/g;

export function sourceAt(address: unknown): AnswerSource | undefined {
	if (typeof address !== 'string' || !URL.canParse(address)) return undefined;
	const { protocol, hostname, href } = new URL(address);
	if (protocol !== 'https:' && protocol !== 'http:') return undefined;
	return { url: href, name: hostname.replace(/^www\./, '') };
}

/**
 * The first page the answer itself links or points to; else the page its result shows. Pages
 * that a search merely found are no source. `pageOf` reads the address of an embed.
 */
export async function sourceOf(
	answer: string,
	resultEmbedId: string | undefined,
	idOf: (ref: string) => string | null | undefined,
	pageOf: (embedId: string) => Promise<unknown>
): Promise<AnswerSource | undefined> {
	for (const [, ref, link] of answer.matchAll(NAMED)) {
		const id = ref && idOf(decodeURIComponent(ref));
		const source = sourceAt(link ?? (id ? await pageOf(id) : undefined));
		if (source) return source;
	}
	return resultEmbedId ? sourceAt(await pageOf(resultEmbedId)) : undefined;
}
