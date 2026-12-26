// contract-test-file: tooling
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	// The compiler's word for a value the page follows; here it is only the value.
	(globalThis as Record<string, unknown>).$state = Object.assign((value: unknown) => value, { raw: (value: unknown) => value });
	return { kinds: {} as Record<string, boolean> };
});
vi.mock('../card/result', () => ({ pictureOfEmbed: async (id: string) => (h.kinds[id] ? { kind: 'image', embedId: id, title: '' } : null) }));
// The real check needs a browser (timeline-sent-pictures.spec.ts).
vi.mock('@openmates/ui/src/utils/svgImage', () => ({ svgImageSource: (code: string) => (code.startsWith('<svg') ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(code)}` : null) }));

import { drawingsIn, SentPictures } from './sentPictures.svelte';

const fence = '`'.repeat(3);
const block = (type: string, id: string): string => `${fence}json\n${JSON.stringify({ type, embed_id: id })}\n${fence}`;
const svg = `${fence}svg:logo.svg\n<svg viewBox="0 0 10 10"><path d="M0 0L9 9" stroke="#111"/></svg>\n${fence}`;

describe('the pictures a person sent', () => {
	it('are found in a drawing written as code', () => {
		const { pictures, words } = new SentPictures().of(`Use this logo\n\n${svg}`);
		expect(pictures).toHaveLength(1);
		expect(pictures[0]).toMatch(/^data:image\/svg\+xml/);
		expect(words.trim()).toBe('Use this logo');
	});
	it('are no other code', () => {
		const code = `Look\n\n${fence}html\n<p>Hello</p>\n${fence}`;
		expect(drawingsIn(code).size).toBe(0);
		expect(new SentPictures().of(code).words).toBe(code);
	});
	it('are found behind another type, and the file is not shown before that is known', async () => {
		h.kinds = { a: true, b: false };
		const message = `Hi\n\n${block('code', 'a')}\n\n${block('pdf', 'b')}`;
		const sent = new SentPictures();
		expect(sent.of(message).words.trim()).toBe('Hi');
		sent.look([message], 'chat', () => true);
		await vi.waitFor(() => expect(sent.of(message).pictures).toEqual(['a']));
		expect(sent.of(message).words).toContain('"b"');
		expect(sent.of(message).words).not.toContain('"a"');
	});
});
