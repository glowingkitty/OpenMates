/**
 * The name of a chat that has none yet is the beginning of its first message. A file, a picture or code
 * sent with it is no part of that name: the app's own list writes "[Image]" there, a card never does.
 * A message of nothing else is named by what was sent, in English and German; every other language
 * reads the English words until they are translated.
 */
const BLOCK = /```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g;
const DRAWING = /^\s*(?:<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*)*<svg[\s>]/;

const en = {
	picture: 'Picture',
	recording: 'Recording',
	video: 'Video',
	place: 'Place',
	page: 'Web page',
	document: 'Document',
	table: 'Table',
	code: 'Code',
	email: 'Email',
	file: 'File'
};
type Sent = keyof typeof en;
const de: typeof en = {
	picture: 'Bild',
	recording: 'Aufnahme',
	video: 'Video',
	place: 'Ort',
	page: 'Webseite',
	document: 'Dokument',
	table: 'Tabelle',
	code: 'Code',
	email: 'E-Mail',
	file: 'Datei'
};

const TYPES: [RegExp, Sent][] = [
	[/image|photo/, 'picture'],
	[/audio|recording/, 'recording'],
	[/video/, 'video'],
	[/location|maps?$/, 'place'],
	[/website/, 'page'],
	[/pdf|doc/, 'document'],
	[/sheet/, 'table'],
	[/code/, 'code'],
	[/mail/, 'email']
];
const named = (type: string): Sent => (/mindmap/.test(type) ? 'file' : (TYPES.find(([known]) => known.test(type))?.[1] ?? 'file'));

/** What a block of a message is: a named file, a drawing as its own code, or other code. */
function sentAs(language: string, content: string): Sent {
	const type = /^json/.test(language.trim()) && /"embed_id"\s*:/.test(content) ? /"type"\s*:\s*"([\w-]+)"/.exec(content)?.[1] : undefined;
	if (type) return named(type);
	return DRAWING.test(content) ? 'picture' : 'code';
}

/** The words of a message without everything sent with them, and what the first of that is. */
export function titleParts(message: string): { words: string; sent?: Sent } {
	let sent: Sent | undefined;
	const words = message
		.replace(BLOCK, (_block, language: string, content: string) => {
			sent ??= sentAs(language, content);
			return ' ';
		})
		.trim();
	// Some older clients saved the reference to a file without a fence.
	if (words.startsWith('{') && /"embed_id"\s*:/.test(words)) return { words: '', sent: sent ?? sentAs('json', words) };
	return { words, sent };
}

/** The plain name of what was sent without words. */
export const sentName = (sent: Sent, language: string | null | undefined): string => (language?.toLowerCase().startsWith('de') ? de : en)[sent];
