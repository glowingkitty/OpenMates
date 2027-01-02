/**
 * What a person typed after sending, while the message was still being checked. The field holds the
 * sent words until they have left; then only these go. Works on the field's own markup.
 */

/** Browsers write a space at the end of a line as a hard one and turn it back with the next letter. */
const spaces = (html: string): string => html.replace(/&nbsp;|\u00a0/g, ' ');
/** How a picture looks is no words: a drawing is hidden until it has flown into the field (draw/handoff.ts). */
const plain = (html: string): string => spaces(html).replace(/(<img\b[^>]*?) style="[^"]*"/g, '$1');
/** The end of the last line: closing tags and the line break some browsers keep there. */
const LINE_END = /(?:\s|<br>|<\/\w+>)+$/;
const LINE_START = /^(?:\s|<br>|<\/\w+>|<div>\s*(?:<br>)?\s*<\/div>)+/;

/** The part of the field that came after the sent words; all of it when the sent words were changed. */
export function typedSince(sent: string, now: string): string {
	const [before, after] = [plain(sent).replace(LINE_END, ''), plain(now)];
	if (!after.startsWith(before)) return now;
	const rest = after.slice(before.length);
	// Goes on in the middle of the last word: the sent text was changed, not continued.
	if (before && /^[\p{L}\p{N}]/u.test(rest)) return now;
	return rest.replace(LINE_START, '').replace(LINE_END, '');
}
