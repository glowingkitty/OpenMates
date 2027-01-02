<!--
  EmbedOverlay: a result or an embed in the chat, tapped to see all of it. The existing embed
  previews announce the tap as the document event "embedfullscreen" (pictures, PDFs and
  recordings with their own events, ../full/mediaViews.ts); the existing full view for that type is shown in the common full screen frame (../full/FullFrame.svelte), growing out
  of what was tapped, and closes back to it. A result with a page of its own (../full/resultPages.ts)
  can be talked about: it stays in view, small above the chat, on a wide screen beside it.
  An explained word opens its Wikipedia article the same way (../full/article.svelte.ts).
-->
<script lang="ts">
	import { normalizeEmbedType } from '@openmates/ui/src/data/embedRegistry.generated';
	import type { EmbedFullscreenDispatchDetail } from '@openmates/ui/src/services/embedFullscreenController';
	import {
		hasFullscreenComponent,
		loadFullscreenComponent,
		resolveRegistryKey
	} from '@openmates/ui/src/services/embedFullscreenResolver';
	import { decodeToonContent, resolveEmbed, resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
	import { isPublicChat } from '../chat/publicChat';
	import { thread } from '../chat/thread.svelte';
	import { nav, openChatOf } from '../core/nav.svelte';
	import FullFrame from '../full/FullFrame.svelte';
	import TalkPin from '../full/TalkPin.svelte';
	import { hidesDetails } from '../full/hiddenDetails';
	import { resultPage } from '../full/resultPages';
	import { watchArticles } from '../full/article.svelte';
	import { watchMedia, type OpenView } from '../full/mediaViews';
	import { watchPresses } from '../full/origin';
	import { watchResultTaps } from '../full/tapResult';
	import { input, showToast } from '../input/inputState.svelte';
	import { sendToCard } from './api';
	import { whenReadable } from './readable';
	import { S } from './strings';

	let {
		title,
		icon,
		chatId,
		listening = true,
		onClosed,
		onReport
	}: {
		/** The card's title, until the view names itself. */
		title: string;
		icon: { icon?: string | null; category?: string | null } | null;
		/** The chat the results belong to; the opened card's own when none is given. */
		chatId?: string | null;
		/** Whether taps on results open here; what is open already stays open. */
		listening?: boolean;
		/** Told when nothing is open any more, also when it could not be opened. */
		onClosed?: () => void;
		onReport?: () => void;
	} = $props();

	/** Their views have to know the chat they were made in: an app's preview is started for it, the last run of a file is kept in it, and documents and tables are edited in it. */
	const IN_CHAT = new Set(['code-application', 'code-code', 'docs-doc', 'sheets-sheet']);
	/** Private details can be hidden in these; today's view offers to show them. */
	const HIDES = new Set(['code-code', 'docs-doc', 'sheets-sheet']);

	let shown = $state.raw<OpenView | null>(null);
	/** The list the shown result was opened from: one step back leads to it. */
	let list: OpenView | null = null;
	let frame = $state<FullFrame>();
	/** The person asks about this result; it stays in view meanwhile. */
	let talking = $state(false);
	/** The chat it is asked in. */
	let askedIn = $state('');
	/** Chat and page side by side need this much; an upright iPad shows the result small on top, as a phone does. */
	const BOTH = 1100;
	let width = $state(0);

	/** The latest press; an earlier one that is still waiting for its result opens nothing any more. */
	let press = 0;

	/** `inside`: pressed on the open page itself, a list of results. */
	async function show(detail: EmbedFullscreenDispatchDetail, inside = false): Promise<void> {
		const mine = ++press;
		const counts = (): boolean => mine === press;
		const embedId = String(detail.embedId ?? '').replace(/^embed:/, '');
		try {
			const given = detail.decodedContent as Record<string, unknown> | null | undefined;
			// The results of an example come with the app and are only found under their own chat.
			const home = detail.sourceChatId ?? chatId ?? thread.chat?.chat_id;
			const from = home && isPublicChat(home) ? { chatId: home } : {};
			const embed = !embedId
				? null
				: given
					? await resolveEmbed(embedId, from)
					: await whenReadable(embedId, { now: (id) => resolveEmbed(id, from), last: (id) => resolveEmbedForOpen(id, from) }, counts);
			if (!counts()) return;
			if (embedId && !embed && !given) return showToast(S.openFailed, true);
			const content =
				given ??
				(embed ? await decodeToonContent(embed.content) : null) ??
				{};
			const type = normalizeEmbedType(detail.embedType || embed?.type || '');
			const key = resolveRegistryKey(type, content);
			if (!key || !hasFullscreenComponent(key)) return showToast(S.noFullView);
			const keepsView = HIDES.has(key) && (await hidesDetails(embedId, home));
			if (!counts()) return;
			const page = keepsView ? null : resultPage(key, content, detail.highlightQuoteText ?? detail.focusSheetRange ?? '', home ?? '', document.documentElement.lang || undefined);
			if (page) page.id = embedId;
			talking = false;
			if (inside && shown?.page?.list) list = shown;
			else leave();
			shown = {
				embedId,
				type,
				page,
				load: () => loadFullscreenComponent(key),
				props: { data: { decodedContent: content, attrs: detail.attrs, embedData: detail.embedData ?? embed ?? undefined }, ...(IN_CHAT.has(key) ? { chatId: detail.sourceChatId ?? chatId ?? thread.chat?.chat_id ?? undefined } : {}) }
			};
		} catch (error) {
			console.error('[timeline/card] opening the embed failed', error);
			showToast(S.openFailed, true);
		}
	}

	$effect(() => {
		if (!listening) return;
		const onOpen = (e: Event): void => {
			const inside = e.target instanceof Element && !!e.target.closest('[data-full-frame]');
			void show((e as CustomEvent<EmbedFullscreenDispatchDetail>).detail, inside);
		};
		document.addEventListener('embedfullscreen', onOpen);
		const stopPresses = watchPresses();
		const stopTaps = watchResultTaps();
		const open = (view: OpenView): void => {
			press++;
			leave();
			talking = false;
			shown = view;
		};
		const stopMedia = watchMedia(open);
		const stopArticles = watchArticles(open, askHere, done);
		return () => {
			press++;
			stopPresses();
			stopTaps();
			stopMedia();
			stopArticles();
			document.removeEventListener('embedfullscreen', onOpen);
		};
	});

	/** A question picked on an article goes into the open card's chat. */
	function askHere(): ((words: string) => Promise<void>) | undefined {
		const open = nav.open;
		return open?.kind === 'card' ? (words) => sendToCard(open.id, words) : undefined;
	}

	/** What was open is not needed any more. */
	function leave(): void {
		list?.page?.close?.();
		shown?.page?.close?.();
		list = null;
	}

	/** Out of a result opened from a list to that list, else out of the frame. */
	function stepBack(): void {
		if (!list) return done();
		shown?.page?.close?.();
		shown = list;
		list = null;
	}

	function done(): void {
		leave();
		shown = null;
		talking = false;
		onClosed?.();
	}

	/** Only a card has a chat of its own to ask in; the drawer over it is the conversation already. */
	const talkable = $derived(nav.open?.kind === 'card' && !nav.drawer && !talking);

	function talk(): void {
		const open = nav.open;
		if (open?.kind !== 'card') return;
		talking = true;
		askedIn = open.id;
		if (open.mode !== 'chat') openChatOf(open.id);
	}

	// The next question names the result, so the answer is about exactly this one.
	$effect(() => {
		if (!talking || !shown?.page) return;
		const { mention, embedId, type } = shown;
		if (mention) input.about = { cardId: askedIn, mention };
		else if (embedId && type) input.about = { cardId: askedIn, embedId, type, app: shown.page.app };
		else return;
		return () => (input.about = null);
	});
	// Leaving the chat, also with Back, ends it.
	$effect(() => {
		if (talking && !(nav.open?.kind === 'card' && nav.open.id === askedIn && nav.open.mode === 'chat')) done();
	});

	/** Opens a result that nobody pressed: it came by a link. */
	export async function open(detail: EmbedFullscreenDispatchDetail): Promise<void> {
		await show(detail);
		if (!shown) onClosed?.();
	}

	/** One step back inside the full view; true when there was one (Escape). */
	export function close(): boolean {
		if (!shown) return false;
		if (talking) {
			done();
			return true;
		}
		if (frame) frame.back();
		else done();
		return true;
	}
</script>

<svelte:window bind:innerWidth={width} />

{#if shown}
	{@const s = shown}
	{#if talking && s.page && width < BOTH}
		<TalkPin page={s.page} onShow={() => (talking = false)} onClose={done} />
	{:else}
	<FullFrame bind:this={frame} page={s.page} beside={talking} onTalk={talkable && (s.load || s.mention) ? talk : undefined} {title} {icon} {onReport} embedId={s.embedId} testId={s.testId ?? 'tl-embed-full'} onClose={stepBack}>
		{#if s.load}{#await s.load() then Full}
			{#if Full}
				<Full {...s.props} embedId={s.embedId || undefined} onClose={done} showChatButton={false} />
			{:else}
				<p role="alert">{S.openFailed}</p>
			{/if}
		{:catch error}
			<p role="alert">{S.openFailed}: {String(error)}</p>
		{/await}{/if}
	</FullFrame>
	{/if}
{/if}

<style>
	p {
		padding: 24px;
		color: var(--askt);
	}
</style>
