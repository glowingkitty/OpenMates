// contract-test-file: tooling
/** The page of one document, and which documents keep today's view. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./DocumentText.svelte', () => ({ default: {} }));
vi.mock('@openmates/ui/src/utils/embedLinkUtils', () => ({}));

const { documentPage } = await import('./documentFile');

const LETTER = {
	title: 'Letter to the landlord',
	filename: 'letter.docx',
	docx_model: { blocks: [{ type: 'heading', level: 1, text: 'The heating' }, { type: 'paragraph', text: 'It has been cold for eleven days.' }] }
};
const page = (content: Record<string, unknown>) => documentPage(content, '');

describe('the page of a document', () => {
	// contract-test: tooling
	it('names the document and how long it is', () => {
		expect(page(LETTER)).toMatchObject({ app: 'docs', name: 'Letter to the landlord', source: '9 words', paper: true });
		expect(page({ ...LETTER, screenshot_s3_keys: { 1: 'a' } })?.source).toBe('1 page');
		expect(page({ ...LETTER, screenshot_s3_keys: { 1: 'a', 2: 'b' } })?.source).toBe('2 pages');
	});

	// contract-test: tooling
	it('finds a name when none is stored', () => {
		expect(page({ html: '<!-- title: "Packing list" --><p>Boxes</p>' })?.title).toBe('Packing list');
		expect(page({ html: '<p>Boxes</p>', filename: 'packing.docx' })?.title).toBe('packing');
		expect(page({ html: '<p>Boxes</p>' })?.title).toBe('Document');
	});

	// contract-test: tooling
	it('leaves what only the current view can show to it', () => {
		expect(page({ ...LETTER, version_number: 2 })).toBeNull();
		expect(page({ ...LETTER, status: 'processing' })).toBeNull();
		expect(page({ title: 'Only pictures', screenshot_s3_keys: { 1: 'a' } })).toBeNull();
	});
});
