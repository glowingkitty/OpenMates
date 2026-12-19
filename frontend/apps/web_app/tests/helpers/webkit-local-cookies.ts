/**
 * WebKit on the plain-HTTP CI origin keeps the session cookies.
 *
 * The API always marks its auth cookies `Secure`. Chromium treats
 * http://localhost as a secure origin and stores them; Playwright's Linux
 * WebKit does not, so it silently drops them and the page signs out right
 * after a successful login. A Set-Cookie header in a fulfilled route response
 * is not reliably stored by WebKit either, so this test-side shim reads the
 * cookies of each `/v1/auth/` response and stores them in the browser context
 * itself, unchanged except without `Secure`. It applies only in WebKit when
 * the app is served over plain HTTP. Product code is untouched.
 */
export {};

import type { BrowserContext, Route } from '@playwright/test';

const AUTH_ROUTE = /\/v1\/auth\//;

type ContextCookie = {
	name: string;
	value: string;
	url: string;
	httpOnly: boolean;
	secure: false;
	sameSite: 'Lax' | 'Strict' | 'None';
	expires?: number;
};

function parseSetCookie(line: string, responseUrl: string, nowSeconds: number): ContextCookie | null {
	const [pair, ...attributes] = line.split(';');
	const separator = pair.indexOf('=');
	if (separator <= 0) return null;
	const cookie: ContextCookie = {
		name: pair.slice(0, separator).trim(),
		value: pair.slice(separator + 1).trim(),
		url: new URL('/', responseUrl).toString(),
		httpOnly: false,
		secure: false,
		sameSite: 'Lax'
	};
	for (const attribute of attributes) {
		const [rawKey, ...rest] = attribute.split('=');
		const key = rawKey.trim().toLowerCase();
		const value = rest.join('=').trim();
		if (key === 'httponly') cookie.httpOnly = true;
		if (key === 'samesite') {
			const lower = value.toLowerCase();
			cookie.sameSite = lower === 'strict' ? 'Strict' : lower === 'none' ? 'None' : 'Lax';
		}
		if (key === 'max-age') cookie.expires = nowSeconds + Number(value);
		if (key === 'expires' && cookie.expires === undefined) {
			const time = Date.parse(value);
			if (!Number.isNaN(time)) cookie.expires = Math.floor(time / 1000);
		}
	}
	// SameSite=None requires Secure; without Secure the same-site default applies.
	if (cookie.sameSite === 'None') cookie.sameSite = 'Lax';
	return cookie;
}

function cookiesFromSetCookie(header: string, responseUrl: string, nowSeconds: number): ContextCookie[] {
	return header
		.split('\n')
		.map((line) => parseSetCookie(line, responseUrl, nowSeconds))
		.filter((cookie): cookie is ContextCookie => cookie !== null);
}

async function keepAuthCookiesOnPlainHttpWebKit(
	context: BrowserContext,
	browserName: string
): Promise<boolean> {
	const baseURL = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
	if (browserName !== 'webkit' || !baseURL.startsWith('http://')) return false;

	await context.route(AUTH_ROUTE, async (route: Route) => {
		const response = await route.fetch();
		const setCookie = response.headers()['set-cookie'];
		if (setCookie) {
			const now = Math.floor(Date.now() / 1000);
			const cookies = cookiesFromSetCookie(setCookie, response.url(), now);
			// An expired cookie (logout) removes it, as the browser would.
			const live = cookies.filter((cookie) => cookie.expires === undefined || cookie.expires > now);
			const expired = cookies.filter((cookie) => cookie.expires !== undefined && cookie.expires <= now);
			if (live.length) await context.addCookies(live);
			for (const cookie of expired) await context.clearCookies({ name: cookie.name });
		}
		await route.fulfill({ response });
	});
	return true;
}

module.exports = { keepAuthCookiesOnPlainHttpWebKit, cookiesFromSetCookie };
