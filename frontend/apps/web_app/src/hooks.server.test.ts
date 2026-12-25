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
			`geolocation=(), microphone=${microphone}, camera=(), interest-cohort=()`
		);
		expect(response.headers.get('X-Frame-Options')).toBe('DENY');
	});
});

describe('microphone and camera for the timeline preview', () => {
	// contract-test: tooling
	it.each([
		['https://app.dev.openmates.org/dev/timeline', '(self)', '(self)'],
		['https://app.dev.openmates.org/dev/timeline?theme=dark', '(self)', '(self)'],
		['http://localhost:5173/dev/timeline', '(self)', '(self)'],
		['https://app.dev.openmates.org/', '(self)', '()'],
		['https://app.dev.openmates.org/dev/timelines', '()', '()'],
		['https://app.dev.openmates.org/dev/timeline/other', '()', '()'],
		['https://app.dev.openmates.org/dev/preview/timeline', '()', '()'],
		['https://app.openmates.org/dev/timeline', '()', '()'],
		['https://openmates.org/dev/timeline', '()', '()'],
		['https://openmates-build.vercel.app/dev/timeline', '()', '()'],
		['https://app.dev.openmates.org.example/dev/timeline', '()', '()'],
	])('allows both only on the timeline address of development (%s)', async (address, microphone, camera) => {
		const url = new URL(address);
		const response = await handle({
			event: { request: new Request(url), url } as Parameters<typeof handle>[0]['event'],
			resolve: async () => new Response(''),
		});
		expect(response.headers.get('Permissions-Policy')).toBe(
			`geolocation=(), microphone=${microphone}, camera=${camera}, interest-cohort=()`
		);
		// Framing stays as it was: only component previews may be framed by this origin.
		expect(response.headers.get('X-Frame-Options')).toBe(url.pathname.startsWith('/dev/preview/') ? 'SAMEORIGIN' : 'DENY');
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
