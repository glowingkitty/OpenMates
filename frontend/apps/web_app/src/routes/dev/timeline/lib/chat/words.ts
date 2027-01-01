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
/** A picture that was uploaded is named by either type, depending on when it was sent. */
const PICTURE = /^(?:image|images-image)$/;
const SKILL = /^app[-_]skill[-_]use$/;

/** The results an answer links to in its words, each once. */
export const linkedRefs = (markdown: string): string[] => [...new Set([...markdown.matchAll(WORD_LINK)].map((m) => decodeURIComponent(m[2])))];

interface Shown {
	/** The embed whose picture already stands above the words. */
	pictured?: string;
	/** An embed that may still become that picture; its place in the words stays closed until that is known. */
	waits?: (embedId: string) => boolean;
	/** Whether the result behind a link is on this device. */
	isHere: (ref: string) => boolean;
}

function embedOf(json: string): { type: string; id: string; reference: boolean } | null {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		// Not an embed but JSON the assistant wrote about; it stays as it is.
		return null;
	}
	if (typeof value !== 'object' || value === null) return null;
	const { type, embed_id: id, reference_only: reference } = value as { type?: unknown; embed_id?: unknown; reference_only?: unknown };
	return typeof type === 'string' && typeof id === 'string' ? { type, id, reference: reference === true } : null;
}

/** The pictures of a message, in their order. */
export function picturesOf(markdown: string): string[] {
	const ids = [...markdown.matchAll(JSON_BLOCK)].map((m) => embedOf(m[1])).filter((e) => !!e && PICTURE.test(e.type));
	return [...new Set(ids.map((e) => e?.id ?? ''))];
}

/** An answer names something besides its words: a result of a skill, a picture, a page. Known from the first word on. */
export const namesEmbed = (markdown: string): boolean => [...markdown.matchAll(JSON_BLOCK)].some((m) => embedOf(m[1]) !== null);

/** What stands in the words of an answer as a preview of its own: a page, code, a document. */
export function writtenEmbeds(markdown: string): string[] {
	const embeds = [...markdown.matchAll(JSON_BLOCK)].map((m) => embedOf(m[1]));
	return [...new Set(embeds.flatMap((e) => (e && !SKILL.test(e.type) && !PICTURE.test(e.type) ? [e.id] : [])))];
}

/**
 * Before the picture above an answer is made: which result in its words it will be drawn from, chosen as
 * in `pictureOfAnswer`. `newest`: the embed that answer names last; a page, map, chart or image comes first.
 */
export function expectedDrawn(markdown: string, newest: string | undefined, look: (embedId: string) => string | undefined): string | undefined {
	const written = writtenEmbeds(markdown);
	if (!newest || !written.includes(newest) || look(newest) !== 'drawn') return undefined;
	return picturesOf(markdown).length > 0 || written.some((id) => look(id) === 'visual') ? undefined : newest;
}

/** Before the picture above an answer is made: its last image or its page, map or chart, the later one, as it is then chosen. */
export function expectedAbove(markdown: string, page: string | undefined): string | undefined {
	const image = picturesOf(markdown).at(-1);
	return image && page && markdown.lastIndexOf(page) > markdown.lastIndexOf(image) ? page : (image ?? page);
}

/** A message without the blocks of these embeds. */
export const withoutEmbeds = (markdown: string, ids: string[]): string =>
	markdown.replace(JSON_BLOCK, (block, json: string) => (ids.includes(embedOf(json)?.id ?? '') ? '' : block));

/** What the person wrote, without the pictures sent with it. */
export const withoutPictures = (markdown: string): string =>
	markdown
		.replace(JSON_BLOCK, (block, json: string) => (PICTURE.test(embedOf(json)?.type ?? '') ? '' : block))
		.replace(/\n{3,}/g, '\n\n')
		.trim();

/** What the bubble of a question shows: a result it only asks about stands in the chat already. Without words it stays. */
export function askedWords(markdown: string): string {
	const said = withoutPictures(markdown);
	const words = said
		.replace(JSON_BLOCK, (block, json: string) => (embedOf(json)?.reference ? '' : block))
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	return words || said;
}

/**
 * The app adds its note on medical, financial or legal advice as a line `---` right below the last
 * sentence. Markdown reads that as the underline of a heading and draws the whole last paragraph large
 * and bold; an empty line between them makes it the thin line it is meant to be. While the answer
 * is being written, the line may be the last thing there is.
 */
const NOTE_LINE = /([^\n])\n(?=---(?:\n?$|\n\*⚠))/g;

export function shownWords(markdown: string, { pictured, waits, isHere }: Shown): string {
	return markdown
		.replace(JSON_BLOCK, (block, json: string) => {
			const embed = embedOf(json);
			if (!embed) return block;
			const left = SKILL.test(embed.type) || PICTURE.test(embed.type) || embed.id === pictured || waits?.(embed.id);
			return left ? LEFT_OVER : block;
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
		.replace(NOTE_LINE, '$1\n\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}
