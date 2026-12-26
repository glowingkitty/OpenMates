// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { sentName, titleParts } from './titleWords';

const fence = '`'.repeat(3);
const file = (type: string): string => `${fence}json\n${JSON.stringify({ type, embed_id: '1f0c' })}\n${fence}`;

describe('the name of a chat without one', () => {
	it.each(['image', 'audio-recording', 'pdf', 'file', 'web-website'])('is only the words, whatever was sent with them (%s)', (type) => {
		expect(titleParts(`${file(type)}\n\nWhat grows here?`).words).toBe('What grows here?');
		expect(titleParts(`What grows here?\n\n${file(type)}`).words).toBe('What grows here?');
	});
	it.each([
		['image', 'Picture', 'Bild'], ['images-image', 'Picture', 'Bild'], ['audio-recording', 'Recording', 'Aufnahme'], ['recording', 'Recording', 'Aufnahme'],
		['pdf', 'Document', 'Dokument'], ['docs-doc', 'Document', 'Dokument'], ['sheets-sheet', 'Table', 'Tabelle'], ['maps', 'Place', 'Ort'],
		['videos-video', 'Video', 'Video'], ['mindmaps-mindmap', 'File', 'Datei'], ['something-new', 'File', 'Datei']
	])('says plainly what was sent without words (%s)', (type, english, german) => {
		const { words, sent } = titleParts(file(type));
		expect(words).toBe('');
		expect(sentName(sent!, 'en')).toBe(english);
		expect(sentName(sent!, 'de-AT')).toBe(german);
		expect(sentName(sent!, 'fr')).toBe(english);
	});
	it('knows a drawing written as code, other code, and a reference without a fence', () => {
		expect(titleParts(`${fence}svg:house.svg\n<svg viewBox="0 0 1 1"></svg>\n${fence}`)).toEqual({ words: '', sent: 'picture' });
		expect(titleParts(`${fence}python\nprint(1)\n${fence}`)).toEqual({ words: '', sent: 'code' });
		expect(titleParts('{"type":"image","embed_id":"1f0c"}')).toEqual({ words: '', sent: 'picture' });
	});
	it('leaves a message of words alone', () => {
		expect(titleParts('What is [Image] in Markdown?')).toEqual({ words: 'What is [Image] in Markdown?', sent: undefined });
	});
});
