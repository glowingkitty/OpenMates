/**
 * The sentence under a question: the last paragraph of the answer that stands before the
 * question. Lines that only separate (---, ***, ===) carry no words and are never shown.
 */
const SEPARATOR = /^[ \t]*[-*_=][ \t\-*_=]*$/gm;

/** Plain words of the last paragraph with any word in it, or '' when there is none. */
export function whyOf(before: string): string {
	const paragraphs = before
		.replace(SEPARATOR, '')
		.split(/\n[ \t]*\n/)
		.map((part) => part.replace(/[*_#>`]/g, '').trim());
	return paragraphs.findLast((part) => /[\p{L}\p{N}]/u.test(part)) ?? '';
}
