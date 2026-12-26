import { describe, expect, it } from 'vitest';
import { handle } from './hooks.server';

describe('microphone permission for voice calls', () => {
	// contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts
	it.each([
		['/', '(self)'],
		['/share/chat/example', '()'],
		['/example', '()'],
	])('limits microphone access on %s', async (path, microphone) => {
		const url = new URL(path, 'https://app.example');
		const response = await handle({
			event: { request: new Request(url), url } as Parameters<typeof handle>[0]['event'],
			resolve: async () => new Response(''),
		});
		expect(response.headers.get('Permissions-Policy')).toBe(
			`geolocation=(), microphone=${microphone}, camera=${microphone}, interest-cohort=()`
		);
		expect(response.headers.get('X-Frame-Options')).toBe('DENY');
	});
});

describe('microphone and camera for the timeline', () => {
	// contract-test: tooling
	it.each([
		['https://app.openmates.org/', '(self)'],
		['https://app.dev.openmates.org/?theme=dark', '(self)'],
		['https://app.openmates.org/dev/timeline', '(self)'],
		['http://localhost:5173/dev/timeline', '(self)'],
		['https://app.dev.openmates.org/dev/timelines', '()'],
		['https://app.dev.openmates.org/dev/timeline/pictures', '()'],
		['https://app.dev.openmates.org/dev/preview/timeline', '()'],
	])('allows both only on the timeline address (%s)', async (address, both) => {
		const url = new URL(address);
		const response = await handle({
			event: { request: new Request(url), url } as Parameters<typeof handle>[0]['event'],
			resolve: async () => new Response(''),
		});
		expect(response.headers.get('Permissions-Policy')).toBe(
			`geolocation=(), microphone=${both}, camera=${both}, interest-cohort=()`
		);
	});
});

describe('framing', () => {
	// contract-test: tooling
	it.each([
		['/', 'DENY', "frame-ancestors 'none'"],
		['/dev/preview/projects/ProjectFolderPreview', 'SAMEORIGIN', "frame-ancestors 'self'"],
		['/dev/previews', 'DENY', "frame-ancestors 'none'"],
	])('lets only this origin frame dev preview pages (%s)', async (path, frameOptions, ancestors) => {
		const url = new URL(path, 'https://app.example');
		const response = await handle({
			event: { request: new Request(url), url } as Parameters<typeof handle>[0]['event'],
			resolve: async () => new Response(''),
		});
		expect(response.headers.get('X-Frame-Options')).toBe(frameOptions);
		expect(response.headers.get('Content-Security-Policy')).toContain(ancestors);
	});
});
