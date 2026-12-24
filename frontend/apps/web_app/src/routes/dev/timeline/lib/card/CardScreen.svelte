<!--
  CardScreen (entry, always mounted by the shell inside the stage): an opened card. Shows the
  result large, the question when the card needs an answer, or the chat; on a laptop the chat
  stands left of the result (pictures vis, q1, q2, chat, L_q, L_split). While a card is held
  (`nav.hold`) the halfway view covers everything. Draws nothing when neither is the case.
  Everything comes from the chat's real messages and embeds on this device.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { back, go, nav } from '../core/nav.svelte';
	import type { QuestionChoice, TimelineCard } from '../core/types';
	import ChatThread from '../chat/ChatThread.svelte';
	import { keepAnswers } from '../chat/keepAnswers';
	import { closeThread, newestAnswer, openThread, thread } from '../chat/thread.svelte';
	import DrawTools from '../draw/DrawTools.svelte';
	import { clearInk } from '../draw/ink.svelte';
	import { setBarSmall, showToast } from '../input/inputState.svelte';
	import { loadQuery } from '../shell/urlState';
	import ArticleOverlay from './ArticleOverlay.svelte';
	import EmbedOverlay from './EmbedOverlay.svelte';
	import HoldView from './HoldView.svelte';
	import MoreMenu from './MoreMenu.svelte';
	import MoveSheet from './MoveSheet.svelte';
	import QuestionView from './QuestionView.svelte';
	import ReportSheet from './ReportSheet.svelte';
	import ResultView from './ResultView.svelte';
	import ShareSheet from './ShareSheet.svelte';
	import { sendToCard } from './api';
	import { loadCards } from './peers';
	import { answerText, interactiveQuestionOf, type OpenQuestion } from './question';
	import { newestResult, type CardResult } from './result';
	import { closeSheet, sheet } from './sheets.svelte';
	import { S } from './strings';

	type Cards = NonNullable<Awaited<ReturnType<typeof loadCards>>>;

	let cards = $state.raw<Cards | null>(null);
	// This screen is always mounted, so answers are kept whether or not a card is open.
	onMount(() => keepAnswers((id) => id === thread.chatId));
	onMount(() => {
		loadCards().then(
			(m) => (cards = m ?? null),
			(error: unknown) => {
				console.error('[timeline/card] the card list did not load', error);
				showToast(S.actionFailed, true);
			}
		);
	});

	const open = $derived(nav.open?.kind === 'card' ? nav.open : null);
	const openId = $derived(open?.id ?? null);
	const known = $derived(openId ? cards?.cardById(openId) : undefined);
	/** Chat cards use the chat id as card id, so a link to an older chat works before it is listed. */
	const chatId = $derived(known ? (known.chatId ?? null) : openId);

	$effect(() => {
		const id = chatId;
		untrack(() => (id ? openThread(id) : closeThread()));
	});

	// The newest result, looked up again when an answer or an embed lands.
	let result = $state.raw<CardResult | null>(null);
	let imageUrl = $state<string | null>(null);
	let looking = $state(true);
	let resultError = $state<string | null>(null);
	const answersKey = $derived(
		thread.messages
			.filter((m) => m.role === 'assistant' && !m.streaming)
			.map((m) => `${m.id}:${m.content.length}`)
			.join()
	);

	$effect(() => {
		const id = chatId;
		void answersKey;
		void thread.embedTick;
		if (!id || !thread.loaded) return;
		let current = true;
		newestResult(untrack(() => [...thread.messages])).then(
			(r) => {
				if (!current) return;
				if (r?.embedId !== result?.embedId || !imageUrl) showResult(r);
				looking = false;
			},
			(error: unknown) => {
				if (!current) return;
				console.error('[timeline/card] reading the result failed', error);
				resultError = S.resultFailed;
				looking = false;
			}
		);
		return () => (current = false);
	});

	function showResult(r: CardResult | null): void {
		if (imageUrl) URL.revokeObjectURL(imageUrl);
		imageUrl = r?.image ? URL.createObjectURL(r.image) : null;
		result = r;
		resultError = null;
	}

	// Another card or closing: nothing of the last one stays.
	let menu = $state(false);
	let answered = $state<string | null>(null);
	/** `more=1` in the opened address: the first card shows its menu, once. */
	let menuFromLink = true;
	$effect(() => {
		const id = openId;
		if (id && menuFromLink) {
			menuFromLink = false;
			menu = loadQuery.get('more') === '1';
		}
		return () => {
			if (!id) return;
			showResult(null);
			looking = true;
			menu = false;
			closeSheet();
			answered = null;
			clearInk();
			setBarSmall(false);
		};
	});

	const card = $derived.by((): TimelineCard | null => {
		if (!openId) return null;
		const base: TimelineCard = known ?? {
			id: openId,
			source: 'chat',
			state: 'done',
			title: thread.title ?? (thread.loaded ? S.untitled : ''),
			chatId: openId,
			time: 0
		};
		return imageUrl ? { ...base, picture: { kind: 'image', embedId: result?.embedId, url: imageUrl } } : base;
	});
	const pictureUrl = $derived(card?.picture?.url);
	const icon = $derived(
		known?.project ?? (thread.icon || thread.category ? { icon: thread.icon, category: thread.category } : null)
	);

	const question = $derived.by((): OpenQuestion | undefined => {
		if (!openId || answered === openId) return undefined;
		return known?.question ? { question: known.question } : interactiveQuestionOf(thread.messages);
	});

	const mode = $derived(open?.mode === 'chat' ? 'chat' : question ? 'question' : 'result');
	const split = $derived(mode === 'chat' && nav.device === 'laptop');
	/** Only a picture can be handed over with the strokes on it, so only then there are pens. */
	const drawable = $derived(!!imageUrl && mode === 'result');

	// `all` is newest first; the next card is the later one, as on the timeline.
	const at = $derived(cards && openId ? cards.timeline.all.findIndex((c) => c.id === openId) : -1);
	const nextId = $derived(at > 0 ? cards?.timeline.all[at - 1]?.id : undefined);
	const prevId = $derived(at >= 0 ? cards?.timeline.all[at + 1]?.id : undefined);

	/** Swiping moves the picture itself, so the place changes without a glide. */
	function stepTo(id: string): void {
		nav.open = { kind: 'card', id, mode: 'result' };
	}

	function showMode(m: 'result' | 'chat'): void {
		if (openId) go({ open: { kind: 'card', id: openId, mode: m } });
	}

	async function answer(picked: QuestionChoice[]): Promise<void> {
		if (!question || !openId) return;
		const id = openId;
		await sendToCard(id, answerText(question, picked));
		answered = id;
		if (nav.open?.kind === 'card' && nav.open.id === id) {
			go({ open: { kind: 'card', id, mode: 'chat' } }, { remember: false });
		}
	}

	function followUp(text: string): void {
		if (!openId) return;
		sendToCard(openId, text).catch((error: unknown) => {
			console.error('[timeline/card] sending the follow-up failed', error);
			showToast(S.answerFailed, true);
		});
	}

	let overlay = $state<EmbedOverlay>();
	let article = $state<ArticleOverlay>();
	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || !open || nav.typing || e.defaultPrevented) return;
		if (article?.close() || overlay?.close() || closeSheet()) return;
		if (menu) menu = false;
		else back();
	}

	/** The opened card's own answer; a card held in the timeline has no words loaded. */
	const heldWords = $derived(nav.hold && nav.hold === card?.id ? newestAnswer()?.content : undefined);
	const held = $derived(
		nav.hold ? (nav.hold === card?.id ? card : (cards?.cardById(nav.hold) ?? null)) : null
	);
</script>

<svelte:window onkeydown={onKey} />

{#snippet chatButton()}
	{#if chatId}
		<button class="cbt" data-testid="tl-open-chat" aria-label={S.openChat} onclick={() => showMode('chat')}>
			<Glyph name="ch" size={24} />
		</button>
	{/if}
{/snippet}

{#snippet resultView(c: TimelineCard)}
	<ResultView
		card={c}
		result={result}
		answer={looking ? undefined : newestAnswer()?.content}
		loading={looking && !!chatId}
		error={resultError ?? thread.error}
		prevId={split ? undefined : prevId}
		nextId={split ? undefined : nextId}
		details={!split}
		onGo={stepTo}
		onHold={() => (nav.hold = c.id)}
	/>
{/snippet}

{#if open && card}
	<!-- The evening is dark even when the app is light: the reused message parts follow this attribute. -->
	<section class="card" data-testid="tl-card-screen" data-card-id={card.id} data-mode={mode} data-theme={nav.dark ? 'dark' : undefined}>
		<header class="ctop">
			<button class="rb l" data-testid="tl-back" aria-label={S.back} onclick={back}>
				<Glyph name="ba" size={24} width={2.2} />{#if nav.device === 'laptop'}{S.back}{/if}
			</button>
			<div class="ti">
				{#if icon}<ProjectIcon icon={icon.icon} category={icon.category} />{/if}
				<b data-testid="tl-card-title">{card.title}</b>
			</div>
			{#if thread.chat}
				<button
					class="rb"
					aria-label={S.more}
					aria-expanded={menu}
					onclick={() => (menu = !menu)}
					data-testid="tl-more"
				>
					<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
				</button>
			{:else}
				<span class="rb gap"></span>
			{/if}
		</header>

		{#if mode === 'question' && question}
			{#key openId}<QuestionView open={question} {pictureUrl} {prevId} {nextId} {chatButton} onGo={stepTo} onAnswer={answer} />{/key}
		{:else if mode === 'chat'}
			<div class="body" class:split data-testid="tl-chat">
				<ChatThread
					{pictureUrl}
					doneMeans={known?.doneMeans}
					onPicture={() => showMode('result')}
					onFollowUp={followUp}
				/>
				{#if split}<div class="vis">{@render resultView(card)}</div>{/if}
			</div>
		{:else}
			{@render resultView(card)}
		{/if}

		{#if mode === 'result' && !nav.typing}
			<div class="ga">
				{#if drawable}<DrawTools />{/if}
				{@render chatButton()}
			</div>
		{/if}

		{#if menu && thread.chat}
			<MoreMenu
				chat={thread.chat}
				mode={mode === 'chat' ? 'chat' : 'result'}
				title={card.title}
				onClose={() => (menu = false)}
			/>
		{/if}
		{#if sheet.open?.kind === 'share'}<ShareSheet chat={sheet.open.chat} title={card.title} />
		{:else if sheet.open?.kind === 'move'}<MoveSheet chat={sheet.open.chat} />
		{:else if sheet.open?.kind === 'report'}<ReportSheet />{/if}
	</section>
	<EmbedOverlay bind:this={overlay} />
	<ArticleOverlay bind:this={article} cardId={card.id} hasChat={!!thread.chat} />
{/if}

{#if held}
	<HoldView card={held} doneMeans={held.doneMeans} line={held.line} words={held.picture?.url ? undefined : heldWords} onRelease={() => (nav.hold = null)} />
{/if}

<style>
	.card {
		position: absolute;
		inset: 0;
		z-index: 10;
		display: flex;
		flex-direction: column;
		background: var(--bg);
	}
	/* Not named "top": the shell styles that class globally, with its own transition name. */
	.ctop {
		flex: none;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 16px 14px 8px;
	}
	:global(.lap) .ctop {
		padding: 18px 26px 10px;
	}
	.rb {
		width: 44px;
		height: 44px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
	}
	.gap {
		background: none;
	}
	:global(.lap) .rb.l {
		width: auto;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 0 18px 0 14px;
		font-weight: 600;
	}
	.ti {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
	}
	.ti b {
		font-weight: 600;
		font-size: 17px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.body {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	.split {
		display: grid;
		grid-template-columns: 420px 1fr;
		grid-template-rows: minmax(0, 1fr);
	}
	.vis {
		display: flex;
		flex-direction: column;
		justify-content: center;
		padding: 0 26px 26px;
		min-height: 0;
	}
	.ga {
		flex: none;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		padding: 8px 16px 4px;
		min-height: 62px;
	}
	.cbt {
		width: 52px;
		height: 52px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
	}
</style>
