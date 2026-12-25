// contract-test-file: tooling
/** Unit tests of the small copy of a photo: redrawn, small, and none where the browser refuses. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@openmates/ui/src/config/api', () => ({ getApiEndpoint: (path: string) => `https://api.example.org${path}` }));
const { MAX_COPY, copyOf, photoThere } = await import('./cardPhoto');

const HIDDEN = 'GPS 52.5 13.4 camera';
const canvas = { width: 0, height: 0, webp: true, alpha: 255, tainted: false, long: 0, drawn: [] as number[] };
let loaded: string[] = [];
let size = { width: 4000, height: 3000 };

beforeEach(() => {
	Object.assign(canvas, { webp: true, alpha: 255, tainted: false, long: 0 });
	loaded = [];
	size = { width: 4000, height: 3000 };
	vi.stubGlobal('fetch', async (url: string) => (loaded.push(url), new Response(new Blob([HIDDEN], { type: url.includes('page') ? 'image/svg+xml' : 'image/jpeg' }))));
	vi.stubGlobal('Image', class {
		src = '';
		naturalWidth = size.width;
		naturalHeight = size.height;
		decode = async (): Promise<void> => void loaded.push(this.src.slice(0, 18));
	});
	vi.stubGlobal('document', {
		createElement: () =>
			Object.assign(canvas, {
				getContext: () => ({
					drawImage: (_: unknown, ...numbers: number[]) => (canvas.drawn = numbers),
					getImageData: () => ({ data: [0, 0, 0, canvas.alpha] })
				}),
				toDataURL: (type: string, quality: number) => {
					if (canvas.tainted) throw new DOMException('refused', 'SecurityError');
					const written = type === 'image/webp' && !canvas.webp ? 'image/png' : type;
					return `data:${written};base64,${'x'.repeat(quality > 0.6 ? canvas.long : 10)}`;
				}
			})
	});
});
afterEach(() => vi.unstubAllGlobals());

describe('the small copy of a photo', () => {
	// contract-test: tooling
	it('is redrawn at the size of the card, without anything hidden in the file', async () => {
		const copy = await copyOf('blob:photo', 400, 250, false);
		expect([canvas.width, canvas.height]).toEqual([400, 300]);
		expect(copy).toMatch(/^data:image\/webp;base64,/);
		expect(copy).not.toContain('GPS');
		// Only the picture that is here already is read.
		expect(loaded).toEqual(['blob:photo', 'blob:photo']);
	});

	// contract-test: tooling
	it('shows a long page from its top and stays within its limit', async () => {
		size = { width: 1000, height: 9000 };
		canvas.long = MAX_COPY;
		const copy = await copyOf('blob:long', 400, 250, true);
		expect(canvas.drawn.slice(0, 4)).toEqual([0, 0, 1000, 2000]);
		expect(copy?.length).toBeLessThan(MAX_COPY);
	});

	// contract-test: tooling
	it('is a JPEG where the browser writes no WebP, and stays see-through when the picture is', async () => {
		canvas.webp = false;
		expect(await copyOf('blob:photo', 400, 250, false)).toMatch(/^data:image\/jpeg/);
		canvas.alpha = 0;
		expect(await copyOf('blob:photo', 400, 250, false)).toMatch(/^data:image\/png/);
	});

	// contract-test: tooling
	it('is not made when the browser refuses to redraw the picture', async () => {
		canvas.tainted = true;
		expect(await copyOf('blob:page', 400, 250, true)).toBeUndefined();
		expect(loaded[1]).toBe('data:image/svg+xml');
	});

	// contract-test: tooling
	it('knows whether the photo is still there, and does not guess when it cannot ask', async () => {
		const asked: string[] = [];
		const answer = (status: number) => vi.stubGlobal('fetch', async (url: string) => (asked.push(url), new Response(null, { status })));
		answer(200);
		expect(await photoThere('chat', 'embed:photo')).toBe(true);
		expect(asked).toEqual(['https://api.example.org/v1/embeds/chats/chat/embeds/photo']);
		answer(404);
		expect(await photoThere('chat', 'photo')).toBe(false);
		answer(503);
		expect(await photoThere('chat', 'photo')).toBeUndefined();
	});
});
