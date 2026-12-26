/**
 * Server hooks — adds security response headers to all routes.
 * Matches the API's Caddy security headers for defense-in-depth.
 * See: deployment/dev_server/Caddyfile lines 28-40
 */
import type { Handle, HandleFetch } from '@sveltejs/kit';
import { assertWebNodeRuntimeSecurity } from './lib/server/webNodeRuntimeSecurity.mjs';
import { opensTimeline } from './lib/timelineOpen';

// SvelteKit loads this module before serving /_app/env.js. Enforce the runtime
// floor at the decoding boundary, never by crashing environment initialization.
// Same-origin fetch can also fall back to a real network request.
export const handleFetch: HandleFetch = async ({ request, fetch }) => {
	assertWebNodeRuntimeSecurity();
	return fetch(request);
};

const SEO_ROUTE_PREFIXES = ['/example', '/intro', '/legal', '/events', '/announcements', '/tips'];

function isSeoRoute(pathname: string): boolean {
	return SEO_ROUTE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
		|| /^\/(?:de\/)?(?:news|blog|social)(?:\/|$)/.test(pathname);
}

/** The development server and a local or isolated test build; never a production or preview host. */
const TIMELINE_DEVICE_HOSTS = ['app.dev.openmates.org', 'localhost', '127.0.0.1'];
/** Added only in a build with the timeline switch. */
const TIMELINE_PRODUCTION_HOSTS = ['app.openmates.org', 'openmates.org'];

/**
 * The timeline (development only) starts calls with voice and camera from its own address, so
 * only this one page on these hosts may ask for both. Everywhere else the rule stays as it was.
 */
function allowsTimelineDevices(url: URL): boolean {
	if (opensTimeline(url.pathname) && TIMELINE_PRODUCTION_HOSTS.includes(url.hostname)) return true;
	return url.pathname === '/dev/timeline' && TIMELINE_DEVICE_HOSTS.includes(url.hostname);
}

function stripDefaultSeoTags(html: string): string {
	return html.replace(
		/\n?\t*<!-- openmates-default-seo:start -->[\s\S]*?<!-- openmates-default-seo:end -->/,
		''
	);
}

export const handle: Handle = async ({ event, resolve }) => {
	// These web routes do not support encoded request bodies. Reject before a
	// handler/library can decode one; Vercel's ingress WAF is additional protection.
	const encoding = event.request.headers.get('content-encoding')?.trim().toLowerCase();
	const response = encoding && encoding !== 'identity'
		? new Response('Unsupported content encoding', { status: 415 })
		: await resolve(event, {
		transformPageChunk: ({ html }) => (isSeoRoute(event.url.pathname) ? stripDefaultSeoTags(html) : html)
	});
	// SSR pages get a SvelteKit preload `Link` header that lists every module of the
	// route graph (tens of KB on /landing). Node's HTTP parser, proxies and link-preview
	// bots reject headers that large. The same preload hints are emitted as <link> tags
	// in the HTML <head>, so first-paint preloading is unchanged without the header.
	response.headers.delete('link');
	// The /dev/preview/compare page shows a component before and after its change in two
	// same-origin iframes (owner UI approval rule, docs/architecture/frontend/ui-approval.md).
	// Only fixture-only preview pages may be framed, and only by this origin.
	const frameableByOwnOrigin = event.url.pathname.startsWith('/dev/preview/');
	response.headers.set('X-Frame-Options', frameableByOwnOrigin ? 'SAMEORIGIN' : 'DENY');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	const timelineDevices = allowsTimelineDevices(event.url);
	response.headers.set(
		'Permissions-Policy',
		// The chat and call UI lives at / (chat IDs are URL fragments).
		`geolocation=(), microphone=${event.url.pathname === '/' || timelineDevices ? '(self)' : '()'}, camera=${timelineDevices ? '(self)' : '()'}, interest-cohort=()`
	);
	response.headers.set(
		'Content-Security-Policy',
		`object-src 'none'; base-uri 'self'; frame-ancestors ${frameableByOwnOrigin ? "'self'" : "'none'"}`
	);
	return response;
};
