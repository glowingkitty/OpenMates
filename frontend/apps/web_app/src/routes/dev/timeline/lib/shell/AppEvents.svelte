<!--
  AppEvents: answers what the shared app parts inside the timeline say to the page around them. In
  the current app ActiveChat and the start page listen; here nobody did, so those presses did
  nothing: the menu on a result, the card of a focus mode, links to chats, projects, runs and settings,
  words for the text field, and questions that need the user's permission. It draws only the current app's own two menus, unchanged.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { resumeLocalAgents } from '@openmates/ui/src/services/localAgentChat';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { authStore } from '@repo/ui';
	import EmbedContextMenu from '@openmates/ui/src/components/embeds/EmbedContextMenu.svelte';
	import FocusModeContextMenu from '@openmates/ui/src/components/embeds/FocusModeContextMenu.svelte';
	import { loadEmbedSaved, savedEmbedIds, toggleEmbedSaved } from '@openmates/ui/src/services/savedEmbedService';
	import { settingsDeepLink } from '@openmates/ui/src/stores/settingsDeepLinkStore';
	import { S } from '../card/strings';
	import { watchPermissions } from '../chat/permissions';
	import { focusPlace, preventFocus, stopFocus, type FocusPress } from '../chat/focus';
	import { copyResult, downloadResult, viewResult } from '../chat/resultActions';
	import { closeResultMenu, mayDownload, maySave, resultMenu } from '../chat/resultMenu.svelte';
	import { nav } from '../core/nav.svelte';
	import { showToast } from '../input/inputState.svelte';
	import { readLink } from '../input/linkDraft.svelte';
	import { prefillOutput, prefillWords } from '../input/prefill';
	import { askLogin, session } from './session.svelte';
	import { keepGiftCode } from './giftLink';
	import { follow, openProject, openSettings, targetOf } from './links';
	import { watchMenuScroll, type MenuScroll } from './menuScroll';

	const result = $derived(resultMenu.open);
	const saveable = $derived(!!result && $authStore.isAuthenticated && maySave(result));
	$effect(() => {
		if (!result || !saveable) return;
		loadEmbedSaved(result.embedId).catch((error: unknown) => console.error('[timeline] reading what is saved failed', error));
	});

	let focus = $state.raw<(FocusPress & { x: number; y: number; isActivated: boolean }) | null>(null);

	let scrolling: MenuScroll | undefined;
	$effect(() => {
		if (result || focus) scrolling?.opened();
	});
	/** The menus ask for this on every scroll, also when the chat scrolls by itself. */
	function onMenuClose(): void {
		if (scrolling?.bySelf()) return;
		closeResultMenu();
		focus = null;
	}

	function failed(error: unknown): void {
		console.error('[timeline] a press on an app part failed', error);
		showToast(S.actionFailed, true);
	}

	function showDetails(press: { focusId: string; appId?: string }): void {
		const place = focusPlace(press.focusId, press.appId);
		if (!place) return;
		if ('projectId' in place) openProject(place.projectId);
		else openSettings(place.settings);
	}

	/** The point under the mouse or the finger. */
	function pointOf(event: MouseEvent | TouchEvent): { x: number; y: number } {
		const at = 'touches' in event ? (event.touches[0] ?? event.changedTouches[0]) : event;
		return { x: at?.clientX ?? 0, y: at?.clientY ?? 0 };
	}

	function onHash(): void {
		if (readLink(location.hash)) return;
		if (location.hash.startsWith('#404=')) {
			replaceState(location.pathname + location.search, page.state);
			return showToast(S.notFound, true);
		}
		const target = targetOf(location.hash);
		if (!target) return;
		// A pairing link and a gift card wait in the address until an account is signed in; they open then.
		if ((target.kind === 'pair' || target.kind === 'gift') && session.phase !== 'signedIn') {
			keepGiftCode(location.hash);
			// A visitor is asked to sign in; the link stays in the address and opens after it.
			if (session.phase === 'visiting') askLogin();
			return;
		}
		// Taken out of the address, so that the same link works a second time.
		replaceState(location.pathname + location.search, page.state);
		if (target.kind === 'none') return showToast(S.notFound, true);
		follow(target);
	}

	/** Escape closes the menu only; the opened chat below it stays. */
	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || (!resultMenu.open && !focus)) return;
		e.preventDefault();
		e.stopPropagation();
		closeResultMenu();
		focus = null;
	}

	onMount(() => {
		const watch = watchMenuScroll(window);
		resumeLocalAgents();
		scrolling = watch;
		const stops: (() => void)[] = [watch.stop, watchPermissions()];
		function on<T>(target: Document | Window, name: string, answer: (detail: T) => unknown): void {
			const listener = (e: Event): void => {
				Promise.resolve(answer((e as CustomEvent<T>).detail)).catch(failed);
			};
			target.addEventListener(name, listener);
			stops.push(() => target.removeEventListener(name, listener));
		}
		on<FocusPress>(document, 'focusModeRejected', preventFocus);
		on<FocusPress>(document, 'focusModeDeactivated', (press) => stopFocus(press));
		on<FocusPress>(document, 'focusModeDetailsRequested', showDetails);
		on<FocusPress & { event: MouseEvent | TouchEvent; isActivated: boolean; isRejected: boolean }>(
			document,
			'focusModeContextMenu',
			({ event, isRejected, ...press }) => {
				if (!isRejected) focus = { ...press, ...pointOf(event) };
			}
		);
		on<{ text: string }>(window, 'docsMessagePrefill', ({ text }) => prefillWords(text));
		on<{ output?: string }>(window, 'codeRunOutputFollowup', ({ output }) => prefillOutput(output ?? ''));
		// A link that opened the page (mail, notification, shared page) is read once the interface stands.
		onHash();
		window.addEventListener('hashchange', onHash);
		window.addEventListener('keydown', onKey, true);
		// What was asked for before this page opened is not a press on it.
		settingsDeepLink.set(null);
		stops.push(
			settingsDeepLink.subscribe((route) => {
				if (!route) return;
				queueMicrotask(() => settingsDeepLink.set(null));
				// Its page reads what the settings panel of the current app was given; it cannot work from here.
				if (route !== 'shared/share') openSettings(route);
			})
		);
		return () => {
			stops.forEach((stop) => stop());
			window.removeEventListener('hashchange', onHash);
			window.removeEventListener('keydown', onKey, true);
			closeResultMenu();
		};
	});

	// The menus stand outside the timeline, which is dark in the evening even when the app is light.
	$effect(() => {
		if ((!result && !focus) || !nav.dark) return;
		document.body.dataset.theme = 'dark';
		return () => delete document.body.dataset.theme;
	});

	// A menu belongs to the place it was opened in.
	$effect(() => {
		void nav.open;
		void nav.view;
		return () => {
			closeResultMenu();
			focus = null;
		};
	});
</script>

{#if result}
	<EmbedContextMenu
		show
		x={result.x}
		y={result.y}
		showShare={false}
		showCopy
		showDownload={mayDownload(result)}
		showAddMemory={saveable}
		addMemoryLabel={$savedEmbedIds.has(result.embedId) ? 'Saved' : 'Save'}
		messageId={result.messageId}
		onClose={onMenuClose}
		onView={() => viewResult(result)}
		onCopy={() => void copyResult(result)}
		onDownload={() => void downloadResult(result)}
		onAddMemory={() => void toggleEmbedSaved(result.embedId).catch(failed)}
	/>
{/if}
{#if focus}
	{@const press = focus}
	<FocusModeContextMenu
		show
		x={press.x}
		y={press.y}
		isActivated={press.isActivated}
		focusModeName={press.focusModeName}
		onClose={onMenuClose}
		onCancelOrStop={() => void (press.isActivated ? stopFocus(press, true) : preventFocus(press)).catch(failed)}
		onDetails={() => showDetails(press)}
	/>
{/if}
