// contract-test-file: tooling
/** What a step shows of the things it found. All contents are invented, with the app's field names. */
import { describe, expect, it } from 'vitest';
import { foundOf } from './stepFound';

describe('foundOf', () => {
	// contract-test: tooling
	it('shows a page by its title, its site and its own picture', () => {
		const found = foundOf('web', 'search', {
			title: 'Facts about the lake', url: 'https://www.example.org/lake', favicon_url: 'https://example.org/i.png',
			thumbnail_original: 'https://example.org/lake.jpg'
		});
		expect(found).toMatchObject({
			look: 'thing', title: 'Facts about the lake', detail: 'example.org',
			image: 'https://example.org/lake.jpg', icon: 'https://example.org/i.png', page: 'https://www.example.org/lake'
		});
	});
	// contract-test: tooling
	it('leaves the picture out when the page has none, so that the icon can stand there', () => {
		const found = foundOf('web', 'search', { title: 'Plain page', url: 'https://example.org' });
		expect(found?.image).toBeUndefined();
		expect(found?.icon).toBeUndefined();
		expect(found?.page).toBe('https://example.org');
	});
	// contract-test: tooling
	it('says how long a connection takes and how often one changes', () => {
		const train = { departure: '2026-03-15T08:36:00', arrival: '2026-03-15T10:25:00', duration: '1h 49m', stops: 0 };
		expect(foundOf('travel', 'search_connections', train)).toMatchObject({ title: '08:36 – 10:25', detail: '1h 49m, direct' });
		expect(foundOf('travel', 'search_connections', { ...train, stops: 2 })?.detail).toBe('1h 49m, 2 changes');
	});
	// contract-test: tooling
	it('names an event first and its day second', () => {
		const found = foundOf('events', 'search', { title: 'Late session', date_start: '2026-03-15T23:30:00+01:00' }, 'en-GB');
		expect(found?.title).toBe('Late session');
		expect(found?.detail).not.toBe('');
	});
	// contract-test: tooling
	it('gives a video its length, its channel and its form', () => {
		const video = { title: 'How to bake', url: 'https://example.org/watch', duration_seconds: 252, channel_name: 'Kitchen', channel_thumbnail: 'https://example.org/c.png' };
		expect(foundOf('videos', 'search', video)).toMatchObject({ look: 'video', length: '4:12', detail: 'Kitchen', icon: 'https://example.org/c.png', upright: false });
		expect(foundOf('videos', 'search', { ...video, url: 'https://example.org/shorts/a' })?.upright).toBe(true);
	});
	// contract-test: tooling
	it('shows a photo without a name, but nothing that has neither', () => {
		expect(foundOf('images', 'search', { image_url: 'https://example.org/a.jpg' })).toMatchObject({ look: 'picture', image: 'https://example.org/a.jpg' });
		expect(foundOf('web', 'search', { url: 'https://example.org' })).toBeNull();
	});
});
