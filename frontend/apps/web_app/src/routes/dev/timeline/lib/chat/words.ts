/**
 * The words of an answer as the opened chat shows them. Results of app skills are not shown there:
 * their blocks and their large previews are taken out together with the empty lines and list points
 * they leave behind, so the answer still reads as a whole. What the assistant itself wrote (code, a
 * document, a table) stays. The link of a word to a result stays while that result is on this
 * device; otherwise only the word is left. Pictures are taken out as well: the chat draws them itself.
 */

const JSON_BLOCK = /```json\n([\s\S]*?)\n```/g;
/** A block of a skill whose end has not been written yet. */
const OPEN_SKILL_BLOCK = /```json\n(?:(?!```)[\s\S])*"app[-_]skill[-_]use(?:(?!```)[\s\S])*$/;
const LARGE_PREVIEW = /\[!\]\(embed:[^)\n]*(?:\)|$)/g;
const WORD_LINK = /\[([^\]\n]*)\]\(embed:([^)\s]+)\)/g;
const LEFT_OVER = '\u0000';
const PICTURE = 'image';

interface Shown {
	/** The embed whose picture already stands above the words. */
	pictured?: string;
	/** Whether the result behind a link is on this device. */
	isHere: (ref: string) => boolean;
}

function embedOf(json: string): { type: string; id: string } | null {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		// Not an embed but JSON the assistant wrote about; it stays as it is.
		return null;
	}
	if (typeof value !== 'object' || value === null) return null;
	const { type, embed_id: id } = value as { type?: unknown; embed_id?: unknown };
	return typeof type === 'string' && typeof id === 'string' ? { type, id } : null;
}

/** The pictures of a message, in their order. */
export function picturesOf(markdown: string): string[] {
	const ids = [...markdown.matchAll(JSON_BLOCK)].map((m) => embedOf(m[1])).filter((e) => e?.type === PICTURE);
	return [...new Set(ids.map((e) => e?.id ?? ''))];
}

/** What the person wrote, without the pictures sent with it. */
export const withoutPictures = (markdown: string): string =>
	markdown
		.replace(JSON_BLOCK, (block, json: string) => (embedOf(json)?.type === PICTURE ? '' : block))
		.replace(/\n{3,}/g, '\n\n')
		.trim();

export function shownWords(markdown: string, { pictured, isHere }: Shown): string {
	return markdown
		.replace(JSON_BLOCK, (block, json: string) => {
			const embed = embedOf(json);
			if (!embed) return block;
			return /^app[-_]skill[-_]use$/.test(embed.type) || embed.type === PICTURE || embed.id === pictured ? LEFT_OVER : block;
		})
		.replace(OPEN_SKILL_BLOCK, LEFT_OVER)
		.replace(LARGE_PREVIEW, LEFT_OVER)
		.replace(WORD_LINK, (link, words: string, ref: string) => (isHere(ref) ? link : words))
		.split('\n')
		.flatMap((line) => {
			if (!line.includes(LEFT_OVER)) return [line];
			const rest = line.replaceAll(LEFT_OVER, '').trimEnd();
			// Only the sign of a list, a quote or a heading is left of this line.
			return /^\s*(?:[-*+>]|\d+[.)]|#{1,6})?\s*$/.test(rest) ? [] : [rest];
		})
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}
