// frontend/apps/web_app/src/service-worker.ts
/**
 * @file service-worker.ts
 * @description The app shell kept on the device, for the Apple app's web
 * interface only (TASK-6546, owner report on TestFlight 118, 19 Dec).
 *
 * Registered only inside the Apple app's WKWebView (`lib/appShellCache.ts`);
 * browsers do not get it, so the 27 May decision to ship no web-app service
 * worker (static/sw.js) stays true for every browser.
 *
 * What it keeps: the start document ("/") and the code, style, font and image
 * files of this app version: SvelteKit's `/_app/` output and the files of
 * `static/`, same origin only. Nothing else: no API call, no
 * auth request, no user data, no decrypted content (those live encrypted in
 * IndexedDB, owned by the client core and the web app, never here).
 *
 * How it serves:
 * - The start document comes from this version's cache at once, online or
 *   offline, and even when the server answers with an error. The browser checks
 *   for a new worker in the background on every launch.
 * - Hashed files (`/_app/immutable/...`) never change, so a kept copy is used
 *   first; any version's copy is good. A file not kept yet is fetched and kept.
 * - A new version keeps all its files while it installs, so a page of that
 *   version never needs one from the server again (the server keeps only the
 *   newest version's files).
 * - A new version installs in the background and waits; it takes over at the
 *   next launch or when the page asks for it at a safe moment (never in the
 *   middle of a session). The previous version's cache is kept, so a page of
 *   the old version never misses one of its files.
 *
 * Design: docs/architecture/apple/web-interface-shell.md ("App shell on the device")
 * Specification: specifications/features/apple-web-interface/specification.yml
 * Assertions: apple-web-interface.shell.device-app-shell, apple-web-interface.shell.never-raw-server-error
 */

/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
/// <reference types="@sveltejs/kit" />

import { build, files, version } from '$service-worker';

const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE_PREFIX = 'om-app-shell-';
const CACHE = `${CACHE_PREFIX}${version}`;
const START_DOCUMENT = '/';
const KEPT_EXTENSIONS = /\.(js|mjs|css|woff2?|ttf|otf|svg|png|jpe?g|webp|avif|ico|json|wasm)$/;
/** The app's own static files (static/); anything else same-origin is left alone. */
const STATIC_FILES = new Set(files);
/** Always from the network: SvelteKit's update check and this worker itself. */
const NETWORK_ONLY = new Set(['/_app/version.json', '/service-worker.js', '/sw.js']);

sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			const start = await fetch(START_DOCUMENT, { cache: 'reload', credentials: 'same-origin' });
			if (!start.ok) throw new Error(`start document answered ${start.status}`);
			await cache.put(START_DOCUMENT, start.clone());
			// The files the start document loads: without them the version is not usable.
			const startFiles = new Set(referencedFiles(await start.text()));
			await cache.addAll([...startFiles]);
			// Every other file of this version too (lazy screens, embeds, settings pages):
			// a deploy removes them from the server, and a page of this version that
			// opens such a screen later reloaded itself (owner, iPad build 124: "keeps
			// crashing"). A file that cannot be fetched now is fetched on first use.
			const rest = build.filter(
				(path) => !startFiles.has(path) && !NETWORK_ONLY.has(path) && KEPT_EXTENSIONS.test(path)
			);
			const missed = await keepAll(cache, rest);
			if (missed > 0) console.warn(`[AppShell] ${missed} of ${rest.length} app files not kept yet`);
		})()
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			// Keep this version and the newest previous one; older ones go.
			const names = (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE);
			const keep = names.at(-1);
			await Promise.all(names.filter((name) => name !== keep).map((name) => caches.delete(name)));
			await sw.clients.claim();
		})()
	);
});

sw.addEventListener('message', (event) => {
	if (event.data?.type === 'activate-new-version') void sw.skipWaiting();
});

sw.addEventListener('fetch', (event) => {
	const request = event.request;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== sw.location.origin || NETWORK_ONLY.has(url.pathname)) return;
	if (request.mode === 'navigate') {
		if (url.pathname === START_DOCUMENT) event.respondWith(startDocument(request));
		return;
	}
	const appFile = url.pathname.startsWith('/_app/') || STATIC_FILES.has(url.pathname);
	if (url.search || !appFile || !KEPT_EXTENSIONS.test(url.pathname)) return;
	event.respondWith(keptFile(request, url.pathname.startsWith('/_app/immutable/')));
});

/** This version's start document; the network only when none is kept yet. */
async function startDocument(request: Request): Promise<Response> {
	const kept = await caches.open(CACHE).then((cache) => cache.match(START_DOCUMENT));
	if (kept) return kept;
	const fresh = await fetch(request);
	if (fresh.ok) await caches.open(CACHE).then((cache) => cache.put(START_DOCUMENT, fresh.clone()));
	return fresh;
}

/**
 * Hashed files: any kept copy first. Other static files: the network first
 * (they keep their name across versions), the kept copy when it fails.
 */
async function keptFile(request: Request, immutable: boolean): Promise<Response> {
	const cache = await caches.open(CACHE);
	if (immutable) {
		const kept = (await cache.match(request)) ?? (await caches.match(request));
		if (kept) return kept;
	}
	try {
		const fresh = await fetch(request);
		if (fresh.ok && fresh.type === 'basic') await cache.put(request, fresh.clone());
		return fresh;
	} catch (error) {
		const kept = await caches.match(request);
		if (kept) return kept;
		throw error;
	}
}

/** Keeps the files a few at a time; returns how many could not be fetched. */
async function keepAll(cache: Cache, paths: string[]): Promise<number> {
	let missed = 0;
	for (let index = 0; index < paths.length; index += 8) {
		const results = await Promise.allSettled(paths.slice(index, index + 8).map((path) => cache.add(path)));
		missed += results.filter((result) => result.status === 'rejected').length;
	}
	return missed;
}

/** Same-origin script, style and preload files named by the start document. */
function referencedFiles(html: string): string[] {
	const files: string[] = [];
	for (const match of html.matchAll(/(?:href|src)="(\/_app\/[^"?#]+)"/g)) files.push(match[1]);
	for (const match of html.matchAll(/import\("(\/_app\/[^"?#]+)"\)/g)) files.push(match[1]);
	return files;
}
