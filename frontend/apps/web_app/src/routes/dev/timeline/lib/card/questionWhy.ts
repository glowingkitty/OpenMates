/**
 * The sentence under a question: the last paragraph of the answer that stands before the
 * question. Lines that only separate (---, ***, ===) carry no words and are never shown.
 */
const SEPARATOR = /^[ \t]*[-*_=][ \t\-*_=]*$/gm;

/** At most this many sentences stand under a question. */
const SENTENCES = 2;
/** A paragraph of a list or a table is never the explanation. */
const LISTED = /^[ \t]*(?:[-*+•]|\d+[.)]|\|)/m;

/** Links stand as their words, and bare addresses are dropped. */
const plain = (text: string): string =>
	text
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/https?:\/\/\S+/g, '')
		.replace(/[*_#>`]/g, '')
		.replace(/[ \t]{2,}/g, ' ')
		.trim();

/** Plain words of the last paragraph with any word in it that is no list or table, at most two sentences; '' when there is none. */
export function whyOf(before: string): string {
	const paragraphs = before
		.replace(SEPARATOR, '')
		.split(/\n[ \t]*\n/)
		.filter((part) => !LISTED.test(part))
		.map(plain);
	const last = paragraphs.findLast((part) => /[\p{L}\p{N}]/u.test(part)) ?? '';
	const sentences = last.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((x) => x.trim()).filter(Boolean) ?? [last];
	return sentences.slice(0, SENTENCES).join(' ');
}
