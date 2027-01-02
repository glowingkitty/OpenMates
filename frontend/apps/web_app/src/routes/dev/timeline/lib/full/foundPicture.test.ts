// contract-test-file: tooling
/** The page of a picture found on a website. */
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('$state', Object.assign(<T>(value: T): T => value, { raw: <T>(value: T): T => value }));
vi.mock('../chat/readFound', () => ({ readFound: () => Promise.resolve(null), readStored: () => Promise.resolve(null), opens: () => true }));
vi.mock('./CodeText.svelte', () => ({ default: {} }));
vi.mock('./DocumentText.svelte', () => ({ default: {} }));
vi.mock('./SheetGrid.svelte', () => ({ default: {} }));
vi.mock('@openmates/ui/src/utils/embedLinkUtils', () => ({}));
vi.mock('./TripText.svelte', () => ({ default: {} }));
vi.mock('./PlaceText.svelte', () => ({ default: {} }));
vi.mock('./ResultRows.svelte', () => ({ default: {} }));
vi.mock('./EventText.svelte', () => ({ default: {} }));
vi.mock('./ConnectionRows.svelte', () => ({ default: {} }));
vi.mock('./FoundGrid.svelte', () => ({ default: {} }));
vi.mock('./WebsiteText.svelte', () => ({ default: {} }));

const { resultPage } = await import('./resultPages');
const KEY = 'images-image-result';
const photo = { title: 'Cabin in the snow', image_url: 'https://photos.example.org/cabin.jpg', source_page_url: 'https://www.example.org/cabin', source: 'example.org' };

describe('the page of a found picture', () => {
	it('names the picture, its site and who made it, and leads to the source', () => {
		const page = resultPage(KEY, { ...photo, attribution: 'Mina Example' });
		expect(page).toMatchObject({ app: 'images', title: 'Cabin in the snow', source: 'example.org, Mina Example', pen: 'colours', go: { label: 'Open the source', href: photo.source_page_url } });
		expect(page?.picture.image).toBe(photo.image_url);
		expect(page?.body).toBeUndefined();
	});
	it('has no button without a page to open', () => {
		expect(resultPage(KEY, { ...photo, source_page_url: 'javascript:alert(1)' })?.go).toBeUndefined();
	});
	it('leaves a result without a picture to the present view', () => {
		expect(resultPage(KEY, { title: 'Cabin in the snow', source_page_url: photo.source_page_url })).toBeNull();
	});
});
