// contract-test-file: tooling
/** The image of a result is the one stored with it, never one made from something else. */
import { describe, expect, it } from 'vitest';
import { foundImage, imageAddress, imageSource } from './foundImage';

describe('imageAddress', () => {
	// contract-test: tooling
	it('takes the largest stored version', () => {
		expect(imageAddress({ thumbnail: 'https://example.org/s.jpg', thumbnail_original: 'https://example.org/l.jpg' })).toBe('https://example.org/l.jpg');
	});
	// contract-test: tooling
	it('reads lists, also joined ones', () => {
		expect(imageAddress({ images: 'https://example.org/a.jpg|https://example.org/b.jpg' })).toBe('https://example.org/a.jpg');
		expect(imageAddress({ image_urls: ['', 'https://example.org/c.jpg'] })).toBe('https://example.org/c.jpg');
	});
	// contract-test: tooling
	it('takes neither icons nor anything that is no web address', () => {
		expect(imageAddress({ favicon: 'https://example.org/i.png', image: 'data:image/png;base64,AA', thumbnail: 'none' })).toBeUndefined();
		expect(imageAddress({})).toBeUndefined();
	});
});

describe('imageSource', () => {
	// contract-test: tooling
	it('names the stored source, else the site, and only for outside pictures', () => {
		expect(imageSource({ source: 'Example Library', source_page_url: 'https://example.org/a' })).toBe('Example Library');
		expect(imageSource({ source_page_url: 'https://www.example.org/a' })).toBe('example.org');
		expect(imageSource({ source: 'upload' })).toBeUndefined();
	});
});

describe('foundImage', () => {
	// contract-test: tooling
	it('gives the address, the source and its page together', () => {
		expect(
			foundImage({
				image_url: 'https://example.org/a.jpg',
				source: 'Example Library',
				source_page_url: 'https://example.org/a'
			})
		).toEqual({ address: 'https://example.org/a.jpg', source: 'Example Library', page: 'https://example.org/a' });
		expect(foundImage({ image_url: 'https://example.org/a.jpg' })).toEqual({ address: 'https://example.org/a.jpg' });
		expect(foundImage({ source: 'Example Library' })).toBeUndefined();
	});
});
