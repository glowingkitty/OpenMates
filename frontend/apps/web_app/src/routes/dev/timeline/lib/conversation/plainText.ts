/**
 * Readable plain text of a chat message for the conversation drawer and the call bar.
 * Messages are markdown with fenced embed references; the drawer and the call bar show words
 * only (prototype: plain sentences), so code fences, embed blocks, links and emphasis marks
 * are reduced to their text. An answer from a call also carries marks for the voice
 * (`<!-- voice:thoughtful -->`), which are never shown. Nothing is added: an empty result means
 * "nothing to show".
 */
import { stripVoiceDeliveryCues } from '@openmates/ui/src/message_parsing/voiceDeliveryCues';

const FENCE = /```[\s\S]*?(```|$)/g;
const IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const LINK = /\[([^\]]+)\]\([^)]*\)/g;
const HEADING = /^#{1,6}\s+/gm;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s+/gm;
const QUOTE = /^\s*>\s?/gm;
/** Underscores mark emphasis only around whole words: `snake_case` keeps them. */
const UNDERSCORE_EMPHASIS = /(^|[^\w])(__|_)(?=\S)([^_]*?\S)\2(?!\w)/gm;
const EMPHASIS = /(\*\*|\*|~~|`)(?=\S)([^*~`]*?\S)\1/g;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}.*$/gm;

/** Markdown to plain sentences; paragraphs are kept as single line breaks. */
export function plainText(markdown: string | null | undefined): string {
	if (!markdown) return '';
	return stripVoiceDeliveryCues(markdown)
		.replace(FENCE, ' ')
		.replace(IMAGE, '$1')
		.replace(LINK, '$1')
		.replace(TABLE_RULE, '')
		.replace(HEADING, '')
		.replace(LIST, '')
		.replace(QUOTE, '')
		.replace(UNDERSCORE_EMPHASIS, '$1$3')
		.replace(EMPHASIS, '$2')
		.replace(/\|/g, ' ')
		.replace(/[ \t]+/g, ' ')
		.replace(/\s*\n\s*\n\s*/g, '\n')
		.trim();
}
