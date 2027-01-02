<!-- figma-visual-proof: not-required. Not made from a Figma file; only the example sentence of the Figma skill names it. -->
<script lang="ts">
	// Import UI styles
	import '@repo/ui/src/styles/buttons.css';
	import '@repo/ui/src/styles/fields.css';
	import '@repo/ui/src/styles/cards.css';
	import '@repo/ui/src/styles/chat.css';
	import '@repo/ui/src/styles/mates.css';
	import '@repo/ui/src/styles/theme.css';
	import '@repo/ui/src/styles/fonts.css';
	import '@repo/ui/src/styles/icons.css';
	import '@repo/ui/src/styles/icon-urls.generated.css';
	import '@repo/ui/src/styles/auth.css';
	import '@repo/ui/src/styles/markdown.css';
	import '@repo/ui/src/styles/settings.css';
	import '@repo/ui/src/styles/animations.css';
	// KaTeX CSS is imported via markdown.css
	import { getApiEndpoint } from '@repo/ui/config/api';
	import { theme, initializeTheme } from '@repo/ui/stores/theme';
	import { initializeUiFont } from '@repo/ui/stores/uiFont';
	import { notificationStore } from '@repo/ui/stores/notificationStore';
	import { onDestroy, onMount, type Component } from 'svelte';
	import { installAccountSuspensionObserver } from '@repo/ui/stores/accountSuspension';
	import { isLiveCollaborationEnabled } from '@repo/ui/config/liveCollaborationFlag';
	import { browser } from '$app/environment';
	import { setupI18n } from '@repo/ui/i18n/setup';
	import { page, updated } from '$app/state';
	import { activateNewAppShellVersion } from '$lib/appShellCache';
	import { markShellStart } from '$lib/shellStartTimes';
	import { beforeNavigate } from '$app/navigation';
	import { installContentZoom } from '$lib/actions/contentZoom';

	let loaded = $state(false);
	// The startup spinner appears only when the dictionary takes noticeably long;
	// a normal start goes straight from the background to the app (TASK-6546).
	const STARTUP_SPINNER_DELAY_MS = 600;
	let startupSlow = $state(false);
	const startupSpinnerTimer = browser ? setTimeout(() => (startupSlow = true), STARTUP_SPINNER_DELAY_MS) : undefined;
	let { children } = $props();
	let isSeoRoute = $derived(
		['/landing', '/example', '/intro', '/legal', '/events', '/announcements', '/tips', '/docs'].some((path) =>
			page.url.pathname === path || page.url.pathname.startsWith(`${path}/`)
		) || /^\/(?:de\/)?(?:news|blog|social)(?:\/|$)/.test(page.url.pathname)
	);
	let MetaTagsComponent = $state<Component | null>(null);
	let ConnectionStatusControllerComponent = $state<Component | null>(null);
	let themeInitialized = $state(false);
	const OPENMATES_FAVICONS = [
		{ key: 'primary', rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
		{ key: 'fallback', rel: 'alternate icon', type: 'image/png', href: '/favicon.png' },
		{ key: 'apple', rel: 'apple-touch-icon', type: '', href: '/favicon.png' }
	] as const;
	const ICON_REL_TOKENS = new Set(['icon', 'apple-touch-icon']);
	let faviconGuardActive = false;
	let faviconObserver: MutationObserver | null = null;
	let removeContentZoom: (() => void) | undefined;

	function isIconLink(link: HTMLLinkElement): boolean {
		return link.relList.contains('apple-touch-icon') || link.rel.split(/\s+/).some((rel) => ICON_REL_TOKENS.has(rel));
	}

	function ensureOpenMatesFavicons() {
		if (!browser || faviconGuardActive) return;
		faviconGuardActive = true;
		faviconObserver?.disconnect();

		try {
			// Some mobile browsers aggressively re-evaluate favicons after SPA title/head
			// updates. Keep result favicons from embed metadata out of the document head.
			const expectedPaths = new Set<string>(OPENMATES_FAVICONS.map((icon) => icon.href));
			document.querySelectorAll<HTMLLinkElement>('link[rel]').forEach((link) => {
				if (!isIconLink(link)) return;

				const hrefPath = new URL(link.getAttribute('href') || '', window.location.origin).pathname;
				if (!expectedPaths.has(hrefPath)) {
					link.remove();
				}
			});

			for (const icon of OPENMATES_FAVICONS) {
				let link = document.querySelector<HTMLLinkElement>(`link[data-openmates-favicon="${icon.key}"]`);
				if (!link || !document.head.contains(link)) {
					link = document.createElement('link');
					link.dataset.openmatesFavicon = icon.key;
					document.head.appendChild(link);
				}

				if (link.getAttribute('rel') !== icon.rel) {
					link.setAttribute('rel', icon.rel);
				}
				if (icon.type && link.getAttribute('type') !== icon.type) {
					link.setAttribute('type', icon.type);
				} else if (!icon.type && link.hasAttribute('type')) {
					link.removeAttribute('type');
				}
				if (link.getAttribute('href') !== icon.href) {
					link.setAttribute('href', icon.href);
				}
			}
		} finally {
			faviconGuardActive = false;
			faviconObserver?.observe(document.head, {
				attributes: true,
				attributeFilter: ['href', 'rel', 'type'],
				childList: true,
				subtree: true
			});
		}
	}

	function applyBrowserChromeTheme(themeName: string) {
		if (!browser) return;

		const backgroundColor = themeName === 'dark' ? '#171717' : '#ffffff';
		const rootElement = document.documentElement;

		rootElement.style.backgroundColor = backgroundColor;
		rootElement.style.colorScheme = themeName;
		document.body.style.backgroundColor = backgroundColor;
		document.querySelectorAll('meta[name="theme-color"]').forEach((themeColorMeta) => {
			themeColorMeta.setAttribute('content', backgroundColor);
			themeColorMeta.removeAttribute('media');
		});
	}

	/**
	 * Track if we've already shown the update notification.
	 * Prevents showing multiple notifications for the same update.
	 */
	let updateNotificationShown = $state(false);
	let updateReloadStarted = false;

	function reloadForUpdate(targetUrl?: string): void {
		if (updateReloadStarted) return;
		updateReloadStarted = true;

		// Apple app: the device-kept shell serves the reload, so let the new
		// version take over first (TASK-6546). Browsers: no worker, no wait.
		void activateNewAppShellVersion().then(() => {
			if (targetUrl) {
				window.location.href = targetUrl;
				return;
			}
			window.location.reload();
		});
	}

	onMount(() => {
		if (!isLiveCollaborationEnabled()) return;
		const lifetime = new AbortController();
		void import('@repo/ui/services/live/liveItemClient')
			.then(({ startLivePrivateCopyRecovery }) => startLivePrivateCopyRecovery(lifetime.signal))
			.catch(() => console.debug('[live] Private-copy recovery could not start'));
		return () => lifetime.abort();
	});

	onMount(async () => {
		removeContentZoom = installContentZoom();
		installAccountSuspensionObserver();
		// Preserve the pre-paint theme until the persisted preference is ready.
		// Async metadata startup must never expose the theme store's light default.
		initializeTheme();
		themeInitialized = true;
		initializeUiFont();
		// Shared Rust core Worker (flag-on builds only; folded away and unbundled otherwise).
		if (import.meta.env.VITE_OPENMATES_RUST_CORE === '1' && browser) void import('$lib/rustCore/shared/sharedWorkerStart').then((shared) => shared.startSharedRustCore());
		// chatState unit: open it now so the first sidebar sort does not wait for the Worker.
		if (import.meta.env.VITE_OPENMATES_RUST_CORE === '1' && browser) void import('@openmates/ui/src/services/rustCore/chatState/chatListUnitClient').then((client) => client.prepareChatStateUnit()).catch((error) => console.error('[chatState] prepare failed', error));
		applyBrowserChromeTheme(document.documentElement.getAttribute('data-theme') || 'light');
		// Only dictionary/local preference readiness gates app text. Auth and sync start afterwards.
		await setupI18n();
		loaded = true;
		clearTimeout(startupSpinnerTimer);
		markShellStart('shell-language-ready');
		if (!isSeoRoute) {
			const [metaTags, connectionStatusController, metaConfig, serverStatus] = await Promise.all([
				import('@repo/ui/components/MetaTags.svelte'),
				import('@repo/ui/components/ConnectionStatusController.svelte'),
				import('@repo/ui/config/meta'),
				import('@repo/ui/stores/serverStatusStore')
			]);
			MetaTagsComponent = metaTags.default;
			ConnectionStatusControllerComponent = connectionStatusController.default;
			await metaConfig.loadMetaTags();
			serverStatus.initializeServerStatus();
		}

		ensureOpenMatesFavicons();
		faviconObserver = new MutationObserver(() => ensureOpenMatesFavicons());
		faviconObserver.observe(document.head, {
			attributes: true,
			attributeFilter: ['href', 'rel', 'type'],
			childList: true,
			subtree: true
		});
		window.addEventListener('focus', ensureOpenMatesFavicons);

		// =====================================================================
		// Privacy-preserving first-party analytics beacon
		// =====================================================================
		// Fires a single lightweight POST to our own API on every page load.
		// No cookies, no third-party scripts, no PII — only aggregate counters
		// stored server-side. See docs/analytics.md for the full design.
		// =====================================================================
		if (browser) {
			// Determine screen size class from viewport width (matches backend buckets)
			const w = window.innerWidth;
			const sc = w < 640 ? 'sm' : w < 1024 ? 'md' : w < 1440 ? 'lg' : 'xl';

			// Record connect time for session duration calculation on pagehide
			const pageLoadTime = Date.now();

			// Helper: send beacon, ignore errors silently
			// NOTE: We intentionally use 'text/plain' as the Blob content-type instead of
			// 'application/json'. 'text/plain' is a CORS-safelisted content-type, which means
			// the browser sends the beacon as a "simple request" with no CORS preflight.
			// Using 'application/json' would trigger a preflight, and the server responds with
			// Access-Control-Allow-Origin: * (wildcard) — which the browser rejects when the
			// request also carries cookies. The backend accepts and parses the JSON body
			// regardless of the declared content-type.
			const sendBeacon = (payload: object) => {
				try {
					navigator.sendBeacon(
						getApiEndpoint('/v1/analytics/beacon'),
						new Blob([JSON.stringify(payload)], { type: 'text/plain' })
					);
				} catch {
					// Analytics failures must never affect the user experience
				}
			};

			// Fire page view beacon immediately.
			// Include document.referrer so the backend can attribute the real external
			// origin (e.g. Google, direct) instead of reading the HTTP Referer header,
			// which always contains the app's own URL when fired from within a SPA.
			const ref = document.referrer || '';
			sendBeacon({ t: 'pv', p: window.location.pathname, sc, r: ref });

			// Fire session duration beacon on page hide (tab close, navigation away)
			window.addEventListener(
				'pagehide',
				() => {
					const elapsed = (Date.now() - pageLoadTime) / 1000; // seconds
					// Bucket client-side so the payload is a short label, not a raw number
					let bucket: string;
					if (elapsed < 30) bucket = '<30s';
					else if (elapsed < 120) bucket = '30s-2m';
					else if (elapsed < 300) bucket = '2m-5m';
					else if (elapsed < 900) bucket = '5m-15m';
					else if (elapsed < 1800) bucket = '15m-30m';
					else if (elapsed < 3600) bucket = '30m-1h';
					else bucket = '1h+';
					sendBeacon({ t: 'sd', d: bucket });
				},
				{ once: true }
			);
		}

		ensureOpenMatesFavicons();

		document.addEventListener('visibilitychange', refreshVisibleFavicons);
	});

	function refreshVisibleFavicons() {
		if (document.visibilityState === 'visible') ensureOpenMatesFavicons();
	}

	onDestroy(() => {
		if (!browser) return;
		removeContentZoom?.();
		faviconObserver?.disconnect();
		document.removeEventListener('visibilitychange', refreshVisibleFavicons);
		window.removeEventListener('focus', ensureOpenMatesFavicons);
	});

	// Watch theme changes and update document attribute
	$effect(() => {
		if (browser && themeInitialized) {
			document.documentElement.setAttribute('data-theme', $theme);
			applyBrowserChromeTheme($theme);
		}
	});

	/**
	 * Show notification when a new app version is detected.
	 * Uses SvelteKit's built-in version detection via $app/state.
	 *
	 * Displays a persistent software_update notification with a "Refresh now" button.
	 * Clicking the button performs a full page reload so the new HTML references
	 * the latest content-hashed assets.
	 *
	 * If the user doesn't click the button, the beforeNavigate hook below
	 * will trigger the same full page update on their next navigation.
	 */
	$effect(() => {
		if (browser && updated.current && !updateNotificationShown) {
			console.log('[Layout] New app version detected, showing notification');
			updateNotificationShown = true;

			notificationStore.softwareUpdate(
				'A new version is available. It will load on your next navigation.',
				{
					actionLabel: 'Refresh now',
					onAction: () => {
						console.log('[Layout] User triggered app update reload via notification button');
						reloadForUpdate();
					},
					dismissible: true
				}
			);
		}
	});

	/**
	 * Auto-refresh on navigation when an update is detected.
	 * This prevents chunk loading errors (404s for old JS chunks) during navigation.
	 *
	 * When user navigates and an update is available:
	 * - Instead of client-side navigation (which might fail due to missing chunks)
	 * - We do a full page navigation to load the new app version
	 */
	beforeNavigate(({ willUnload, to }) => {
		if (updated.current && !willUnload && to?.url) {
			console.log('[Layout] New version detected, performing full page navigation');
			reloadForUpdate(to.url.href);
		}
	});
</script>

<!-- Public SEO routes retain server HTML; app text waits for its selected dictionary. -->
{#if loaded && !isSeoRoute && MetaTagsComponent && ConnectionStatusControllerComponent}
	<MetaTagsComponent />
	<ConnectionStatusControllerComponent />
{/if}
<main>
	{#if isSeoRoute || loaded}
		{@render children()}
	{:else}
		<div class="language-startup" data-testid="language-startup" aria-busy="true">
			{#if startupSlow}<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="60 40" /></svg>{/if}
		</div>
	{/if}
</main>

<style>
	/* Keep touch scrolling and reserve pinch and double-tap for app content. */
	:global(html) {
		touch-action: pan-x pan-y;
	}

	/* Embed cards disable hit testing for their decorative layers. Media needs
	   its own touch target while the card still receives ordinary clicks. */
	:global([data-testid="embed-preview"] img:not([alt=""]):not([aria-hidden="true"])) {
		pointer-events: auto;
	}

	:global([data-content-zoomed]) {
		transform-origin: top left;
		translate: var(--content-zoom-offset);
		scale: var(--content-zoom-scale);
		clip-path: var(--content-zoom-clip);
		touch-action: none;
		cursor: grab;
	}

	:global([data-content-zoomed]:active) {
		cursor: grabbing;
	}

	.language-startup { min-height: 100dvh; display: grid; place-items: center; color: var(--color-font-tertiary); }
	.language-startup svg { animation: language-startup-spin 1s linear infinite; }
	@keyframes language-startup-spin { to { transform: rotate(360deg); } }
	@media (prefers-reduced-motion: reduce) { .language-startup svg { animation: none; } }

	/* Apply background color to the body */
	:global(html),
	:global(body) {
		background-color: var(--color-grey-0);
		min-height: 100%;
	}

	:global([data-testid='action-buttons'] > .left-buttons > * > button),
	:global([data-testid='action-buttons'] > .right-buttons > button),
	:global([data-testid='action-buttons'] > .right-buttons > * > button) {
		filter: none;
		transition: filter 0.15s ease-in-out;
	}

	@media (hover: hover) {
		:global([data-testid='action-buttons'] > .left-buttons > * > button:hover),
		:global([data-testid='action-buttons'] > .right-buttons > button:hover),
		:global([data-testid='action-buttons'] > .right-buttons > * > button:hover) {
			filter: drop-shadow(0 2px 2px rgba(0, 0, 0, 0.12));
		}
	}
</style>
