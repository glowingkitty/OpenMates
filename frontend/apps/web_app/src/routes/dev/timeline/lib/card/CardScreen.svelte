<!--
  CardScreen (entry, always mounted by the shell inside the stage): an opened card. A question
  with its answer is a normal chat: no drawing tools and no chat button there. Its picture, or a
  card whose result is itself an embed, opens large with both; the chat it was opened from stays
  below, so back returns to the same place. A card that needs an answer shows its question. On a
  laptop the chat of such an embed stands left of it (picture L_split). While a card is held
  (`nav.hold`) the halfway view covers everything. Draws nothing when neither is the case.
  Everything comes from the chat's real messages and embeds on this device.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { embedStore } from '@repo/ui';
	import { SEND_CHAT_MESSAGE_EVENT } from '@openmates/ui/src/components/embeds/slides/slidesTemplateUse';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { back, backPlace, beforeCardOpens, go, nav } from '../core/nav.svelte';
	import { screenOf } from '../core/screenOf';
	import { VISUAL_KINDS, type CardPicture, type QuestionChoice, type TimelineCard } from '../core/types';
	import ChatThread from '../chat/ChatThread.svelte';
	import type { MadePicture } from '../chat/answerPicture';
	import { keepAnswers } from '../chat/keepAnswers';
	import { picturesOf } from '../chat/words';
	import { closeThread, newestAnswer, openThread, retryThread, thread } from '../chat/thread.svelte';
	import DrawTools from '../draw/DrawTools.svelte';
	import { clearInk } from '../draw/ink.svelte';
	import { input, setBarSmall, showToast } from '../input/inputState.svelte';
	import { latestAnswer } from '../data/chatContent';
	import { dayLabel } from '../data/days';
	import { session } from '../shell/session.svelte';
	import { loadQuery } from '../shell/urlState';
	import ArticleOverlay from './ArticleOverlay.svelte';
	import EmbedOverlay from './EmbedOverlay.svelte';
	import { watchHolding } from './hold.svelte';
	import HoldView from './HoldView.svelte';
	import MoreMenu from './MoreMenu.svelte';
	import MoveSheet from './MoveSheet.svelte';
	import QuestionView from './QuestionView.svelte';
	import ReportSheet from './ReportSheet.svelte';
	import ResultView from './ResultView.svelte';
	import ShareSheet from './ShareSheet.svelte';
	import { isIdea, openIdea, sendToCard } from './api';
	import { loadCards, loadPictures } from './peers';
	import { answerText, interactiveQuestionOf, type OpenQuestion } from './question';
	import { sourceOf, type AnswerSource } from './answered';
	import { newestResult, pageOf, wordsOf, type CardResult, type FoundResult } from './result';
	import { closeSheet, openReport, sheet } from './sheets.svelte';
	import { S } from './strings';

	type Cards = NonNullable<Awaited<ReturnType<typeof loadCards>>>;
	type Pictures = NonNullable<Awaited<ReturnType<typeof loadPictures>>>;

	let cards = $state.raw<Cards | null>(null);
	let pictures = $state.raw<Pictures | null>(null);
	// This screen is always mounted, so answers are kept whether or not a card is open.
	onMount(() => keepAnswers((id) => id === thread.chatId));
	onMount(watchHolding);
	onMount(() => {
		loadCards().then(
			(m) => (cards = m ?? null),
			(error: unknown) => {
				console.error('[timeline/card] the card list did not load', error);
				showToast(S.actionFailed, true);
			}
		);
		loadPictures().then(
			(m) => (pictures = m ?? null),
			(error: unknown) => console.error('[timeline/card] the card pictures did not load', error)
		);
	});

	const open = $derived(nav.open?.kind === 'card' ? nav.open : null);
	const openId = $derived(open?.id ?? null);
	const known = $derived(openId ? cards?.cardById(openId) : undefined);
	/** Chat cards use the chat id as card id, so a link to an older chat works before it is listed. */
	const chatId = $derived(known ? (known.chatId ?? null) : openId);

	/** Read from the tap on: the messages arrive while the screen is still being built. */
	onMount(() =>
		beforeCardOpens((id) => {
			const listed = cards?.cardById(id);
			const chat = listed ? listed.chatId : id;
			if (chat) openThread(chat, true);
		})
	);
	$effect(() => {
		const id = chatId;
		untrack(() => (id ? openThread(id) : closeThread()));
	});

	// The newest result, looked up again when an answer or an embed lands.
	let result = $state.raw<CardResult | null>(null);
	let imageUrl = $state<string | null>(null);
	let looking = $state(true);
	/** Which embed the result is, before its picture is loaded; undefined while it is looked for. */
	let found = $state.raw<FoundResult | null | undefined>();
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
		newestResult(untrack(() => [...thread.messages]), (which) => {
			if (current) found = which;
		}).then(
			(r) => {
				if (!current) return;
				if (r?.embedId !== result?.embedId || !imageUrl) showResult(r);
				looking = false;
			},
			(error: unknown) => {
				if (!current) return;
				console.error('[timeline/card] reading the result failed', error);
				resultError = S.resultFailed;
				found ??= null;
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

	/** The words themselves say that a picture belongs to them, before (or without) its embed being read. */
	const main = $derived.by((): FoundResult | undefined => {
		if (found) return found;
		for (const m of thread.messages.toReversed()) {
			const embedId = m.role === 'assistant' && !m.streaming ? picturesOf(m.content).at(-1) : undefined;
			if (embedId) return { kind: 'image', embedId, answerId: m.id };
		}
		return undefined;
	});
	/** The answer the picture and the source belong to: the one with the result, else the newest finished one. */
	const shownAnswer = $derived(
		found === undefined && !main
			? undefined
			: (thread.messages.find((m) => m.id === main?.answerId) ??
					thread.messages.findLast((m) => m.role === 'assistant' && !m.streaming))
	);
	let source = $state.raw<AnswerSource | undefined>();
	/** The answer whose source has been read, with or without one. */
	let sourceReadFor = $state<string | undefined>();
	/** Everything that stands in the chat is known, so nothing has to move once it is shown. */
	const chatReady = $derived(found !== undefined && (!shownAnswer || sourceReadFor === shownAnswer.id));
	$effect(() => {
		const said = shownAnswer?.content;
		const answerId = shownAnswer?.id;
		const embedId = main?.embedId;
		void thread.embedTick;
		if (!said) {
			source = undefined;
			return;
		}
		let current = true;
		sourceOf(said, embedId, (ref) => embedStore.resolveByRef(ref), pageOf).then(
			(page) => {
				if (!current) return;
				source = page;
				sourceReadFor = answerId;
			},
			(error: unknown) => {
				console.error('[timeline/card] reading the source failed', error);
				if (!current) return;
				source = undefined;
				sourceReadFor = answerId;
			}
		);
		return () => (current = false);
	});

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
			found = undefined;
			sourceReadFor = undefined;
			menu = false;
			closeSheet();
			answered = null;
			own = null;
			drawnOn = null;
			clearInk();
			setBarSmall(false);
		};
	});

	/** A picture of the chat, opened large instead of the card's result. It stays in the chat below. */
	let own = $state.raw<{ key: string; result: CardResult | null; shown: CardPicture } | null>(null);
	const ownOpen = $derived(open?.mode === 'result' ? own : null);
	$effect(() => {
		if (!own || open?.mode === 'result') return;
		// Back in the chat: it glides to its place first, then the answer's picture has the name again.
		const timer = setTimeout(() => (own = null), 700);
		return () => clearTimeout(timer);
	});

	/** A new chat gets its name while the first answer is written; until then it has none, and that is not "untitled". */
	const hasAnswer = $derived(thread.messages.some((m) => m.role === 'assistant' && !m.streaming));
	const card = $derived.by((): TimelineCard | null => {
		if (!openId) return null;
		const base: TimelineCard = known ?? {
			id: openId,
			source: 'chat',
			state: 'done',
			title: thread.title ?? (thread.loaded && hasAnswer ? S.untitled : ''),
			chatId: openId,
			time: 0
		};
		return imageUrl ? { ...base, picture: { kind: 'image', embedId: result?.embedId, url: imageUrl } } : base;
	});
	/** The card with the picture that stands large now. */
	const shownCard = $derived<TimelineCard | null>(
		card && ownOpen ? { ...card, picture: ownOpen.shown } : card
	);
	const pictureUrl = $derived(card?.picture?.url);
	/** The list knows it at the tap; waiting for the chat would push the title aside later. */
	const icon = $derived(
		known?.project ??
			(thread.icon || thread.category ? { icon: thread.icon, category: thread.category } : null) ??
			(openId ? (cards?.chatLook(openId) ?? null) : null)
	);

	const question = $derived.by((): OpenQuestion | undefined => {
		if (!openId || answered === openId) return undefined;
		return known?.question ? { question: known.question } : interactiveQuestionOf(thread.messages);
	});

	/** The picture was opened from this card's chat, which waits below it where the user left it. */
	const chatBelow = $derived.by(() => {
		// Looked up when the place changes, not when the history does: going back takes the entry away
		// a moment before the picture closes, and the chat must not be taken down in between.
		const from = open?.mode === 'result' ? untrack(backPlace)?.open : null;
		return from?.kind === 'card' && from.id === openId && from.mode === 'chat';
	});
	/** The picture of a template: of the answer it was opened from, else the one the card shows. */
	const info = $derived((ownOpen ? ownOpen.shown : card && pictures?.pictureOf({ ...card, picture: known?.picture }))?.drawn?.info);
	/** What a skill found is no screen of its own, unless the card says that it is the answer. */
	const large = $derived(!!result && (result.kind !== 'list' || !!known?.result));
	/** A picture, a video or a small app is there itself; of anything else the large view has only the preview. */
	const showsItself = $derived(!!result && (result.kind === 'image' || result.kind === 'video' || !!result.html));
	/** An address can ask for the result of a chat that has only words; that is its chat. */
	const onlyWords = $derived(!looking && !large && !(card && pictures?.hasPicture(card)) && !info && !resultError && !thread.error && !!chatId && !chatBelow);
	/** A card with a picture or a result opens that; its open question, with its choices, is answered in the chat below. Only a stored card question or a card without a picture keeps the question view. */
	const hasResult = $derived(large || !!(card && pictures?.hasPicture(card)) || !!info);
	const mode = $derived(
		open?.mode === 'chat' ? 'chat' : ownOpen ? 'result' : question && (known?.question || !hasResult) ? 'question' : onlyWords ? 'chat' : 'result'
	);
	$effect(() => {
		input.overResult = !!open && mode !== 'chat';
		return () => (input.overResult = false);
	});
	/** Only next to a result that is itself an embed; a question with its answer is one normal chat. */
	const split = $derived(mode === 'chat' && nav.device === 'laptop' && !!result && !info && !!known?.result);
	/** The answer whose result stands next to the chat. */
	const beside = $derived(split ? shownAnswer?.id : undefined);
	/** There is a finished answer; before the chat is read, the card says so. */
	const chatPicture = $derived(
		!split &&
			!!card &&
			(hasAnswer || (!thread.loaded && (main?.kind === 'image' || known?.state === 'done')))
	);
	const timelinePicture = $derived(card ? (card.picture?.url ? card.picture : pictures?.pictureOf(card)) : undefined);
	/** The colour the card has in the timeline; without a drawn picture there, the same order of project, category and chat. */
	const tint = $derived(
		card
			? (pictures?.pictureOf(card)?.drawn?.tint ?? card.project?.id ?? cards?.chatLook(card.id)?.category ?? card.chatId ?? card.id)
			: ''
	);
	/** An embed that stands in the picture is not shown a second time in the words. */
	const picturedEmbed = $derived(main && VISUAL_KINDS.includes(main.kind) ? main.embedId : undefined);
	/** From the room's lower edge to the window's: a tall picture runs on there, behind the buttons. */
	let room = $state<HTMLElement>();
	let roomHeight = $state(0);
	let below = $state(0);
	$effect(() => {
		// The room is laid out anew whenever what stands below it changes its height.
		if (roomHeight && room) below = Math.max(0, window.innerHeight - room.getBoundingClientRect().bottom);
	});
	/** Only a picture can be handed over with the strokes on it, so only then there are pens. */
	const drawable = $derived(!info && (ownOpen ? !!ownOpen.result : !!imageUrl) && mode === 'result');

	// `all` is newest first; the next card is the later one, as on the timeline.
	const at = $derived(cards && openId ? cards.timeline.all.findIndex((c) => c.id === openId) : -1);
	const nextId = $derived(at > 0 ? cards?.timeline.all[at - 1]?.id : undefined);
	const prevId = $derived(at >= 0 ? cards?.timeline.all[at + 1]?.id : undefined);

	/** Swiping moves the picture itself, so the place changes without a glide. */
	function stepTo(id: string): void {
		nav.open = { kind: 'card', id, mode: screenOf(cards?.cardById(id)) };
	}

	/** An address asked for the result of a chat of words: what is left, and returned to, is its chat. */
	function nameChat(): void {
		if (openId && mode === 'chat' && open?.mode === 'result') nav.open = { kind: 'card', id: openId, mode: 'chat' };
	}

	function showMode(m: 'result' | 'chat'): void {
		if (!openId) return;
		nameChat();
		go({ open: { kind: 'card', id: openId, mode: m } });
	}

	/** Strokes stay on the picture they were drawn on, not on the next one that is opened. */
	let drawnOn: string | null = null;
	function drawOn(what: string): void {
		if (drawnOn && drawnOn !== what) clearInk();
		drawnOn = what;
	}

	function openResult(): void {
		drawOn('answer');
		own = null;
		showMode('result');
	}

	function openOwn(next: NonNullable<typeof own>): void {
		drawOn(next.key);
		// Before the picture is set, which would itself end the chat that such an address shows.
		nameChat();
		own = next;
		showMode('result');
	}

	const openPicture = (picture: CardResult, url: string): void =>
		openOwn({ key: picture.embedId, result: picture, shown: { kind: 'image', embedId: picture.embedId, url } });

	/** The picture above an answer: the card's result itself, or what was made of that answer. */
	function openAnswerPicture(id: string | undefined, made: MadePicture | undefined): void {
		// Until the answer has its own, the card's picture stands there, and that is what was pressed.
		const shown = made ? made.picture : card && pictures?.pictureOf(card);
		if (id && shown?.drawn?.info) return openOwn({ key: id, result: null, shown });
		const from = made?.opens ?? made?.from;
		if (!id || !made || (large && from && from === main?.embedId && (showsItself || !made.opens))) return openResult();
		// A page, map or chart opens itself with one press, not only its picture (EmbedOverlay).
		if (made.opens) return void document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: { embedId: made.opens, embedType: '' } }));
		const { kind, embedId, url } = made.picture;
		// Only a picture of the chat itself can be drawn on, not one from a page on the web.
		const result = kind === 'image' && embedId && url && made.from === embedId ? { kind, embedId, title: '' } : null;
		openOwn({ key: id, result, shown: made.picture });
	}

	async function answer(picked: QuestionChoice[]): Promise<void> {
		if (!question || !openId) return;
		const id = openId;
		if (known && isIdea(known)) {
			// Its only choice is to show it: nothing is sent, the idea becomes a chat.
			try {
				await openIdea(known, 'result');
			} catch (error) {
				console.error('[timeline/card] opening the idea failed', error);
				showToast(error instanceof Error ? error.message : S.ideaFailed, true);
			}
			return;
		}
		await sendToCard(id, answerText(question, picked));
		answered = id;
		if (nav.open?.kind === 'card' && nav.open.id === id) {
			go({ open: { kind: 'card', id, mode: 'chat' } }, { remember: false });
		}
	}

	/** The last suggestion that was pressed: under way until it is through, and never sent twice for one answer. */
	let followed = $state<{ card: string; text: string; after: string | undefined; underWay: boolean } | null>(null);
	function followUp(text: string): void {
		if (!openId) return;
		const after = newestAnswer()?.id;
		if (followed?.card === openId && (followed.underWay || (followed.text === text && followed.after === after))) return;
		followed = { card: openId, text, after, underWay: true };
		const press = followed;
		sendToCard(openId, text).then(
			() => (press.underWay = false),
			(error: unknown) => {
				if (followed === press) followed = null;
				console.error('[timeline/card] sending the follow-up failed', error);
				showToast(S.answerFailed, true);
			}
		);
	}

	/** "Use this design" of slides sends its words as the current app does: like a suggestion. */
	onMount(() => {
		const onSend = (e: Event): void => {
			const { message } = (e as CustomEvent<{ message?: string }>).detail;
			if (message) followUp(message);
		};
		window.addEventListener(SEND_CHAT_MESSAGE_EVENT, onSend);
		return () => window.removeEventListener(SEND_CHAT_MESSAGE_EVENT, onSend);
	});

	const onReport = $derived(thread.chat ? () => thread.chat && openReport(thread.chat) : undefined);
	let overlay = $state<EmbedOverlay>();
	let article = $state<ArticleOverlay>();
	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || !open || nav.drawer || nav.typing || e.defaultPrevented) return;
		if (closeSheet() || article?.close() || overlay?.close()) {
			// The view inside listens for Escape as well; one press goes one step back.
			e.preventDefault();
			return;
		}
		if (menu) menu = false;
		else back();
	}

	const held = $derived(
		nav.hold ? (nav.hold === card?.id ? shownCard : (cards?.cardById(nav.hold) ?? null)) : null
	);
	const heldLook = $derived(
		nav.hold === card?.id ? icon : held && (held.project ?? cards?.chatLook(held.id) ?? null)
	);
	const heldLine = $derived.by(() => {
		if (!held || held.line) return held?.line;
		if (held.state === 'needs_you') return S.needsYou;
		if (held.state === 'running') return S.running;
		return held.time > 0 ? dayLabel(held.time) : undefined;
	});

	// Words of a held card: the opened one has its chat, one on the timeline reads its last messages.
	let heldWords = $state<string | undefined>();
	$effect(() => {
		const id = nav.hold;
		if (!id) return;
		const own = untrack(() => (id === card?.id ? newestAnswer()?.content : undefined));
		const chat = untrack(() => held?.chatId);
		heldWords = own === undefined ? (chat ? undefined : '') : wordsOf(own);
		if (own !== undefined || !chat) return;
		const reading = new AbortController();
		void latestAnswer(chat, reading.signal).then((read) => {
			if (!reading.signal.aborted) heldWords = wordsOf(read?.answer ?? '');
		});
		return () => reading.abort();
	});
</script>

<svelte:window onkeydown={onKey} />

{#snippet chatButton()}
	{#if chatId}
		<button class="cbt" data-testid="tl-open-chat" aria-label={S.openChat} onclick={() => (chatBelow ? back() : showMode('chat'))}>
			<Glyph name="ch" size={24} />
		</button>
	{/if}
{/snippet}

{#snippet resultView(large: TimelineCard)}
	<ResultView
		card={large}
		result={ownOpen ? ownOpen.result : result}
		{info}
		loading={!ownOpen && (looking || thread.fetching) && !!chatId}
		error={ownOpen ? null : (resultError ?? (thread.error ? S.loadFailed : null))}
		onRetry={thread.error ? retryThread : undefined}
		prevId={split || ownOpen ? undefined : prevId}
		nextId={split || ownOpen ? undefined : nextId}
		onGo={stepTo}
		below={info ? below : 0}
		corner={info && !split && !nav.typing ? chatButton : undefined}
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
			<!-- There from the first moment; tapped before the chat is read, the menu opens as soon as it is. -->
			{#if thread.chat || (known?.chatId && !thread.error)}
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
			{#key openId}<QuestionView cardId={card.id} open={question} {pictureUrl} {prevId} {nextId} {chatButton} onGo={stepTo} onAnswer={answer} />{/key}
		{:else}
			<div class="room" bind:this={room} bind:clientHeight={roomHeight}>
				{#if mode === 'chat' || chatBelow}
					<div class="body" class:split class:under={mode !== 'chat'} inert={mode !== 'chat'} data-testid="tl-chat">
						{#key openId}<ChatThread
							{card}
							glides={mode === 'chat' && !split}
							ready={chatReady}
							picture={chatPicture}
							cardPicture={timelinePicture}
							{tint}
							{beside}
							answerId={shownAnswer?.id}
							{picturedEmbed}
							{source}
							doneMeans={known?.doneMeans}
							openedPicture={own?.key}
							onAnswerPicture={openAnswerPicture}
							onMessagePicture={openPicture}
							pressed={followed?.card === openId && followed.underWay ? followed.text : undefined}
							onFollowUp={followUp}
						/>{/key}
						{#if split}<div class="vis">{@render resultView(shownCard ?? card)}</div>{/if}
					</div>
				{/if}
				{#if mode === 'result'}
					<div class="body" class:deep={info} style:--below="{below}px">
						{@render resultView(shownCard ?? card)}
						{#if !nav.typing && !info}
							<div class="ga">
								{#if drawable}<DrawTools />{/if}
								{@render chatButton()}
							</div>
						{/if}
					</div>
				{/if}
			</div>
		{/if}

		<!-- Renaming, sharing and deleting wait until the server has confirmed the sign-in. -->
		{#if menu && thread.chat && session.confirmed}
			<MoreMenu
				chat={thread.chat}
				mode={mode === 'chat' ? 'chat' : 'result'}
				title={card.title}
				onClose={() => (menu = false)}
			/>
		{/if}
		<!-- Below the sheets: a problem can be reported from the full view. -->
		<EmbedOverlay
			bind:this={overlay}
			title={card.title}
			{icon}
			{onReport}
			listening={!nav.drawer}
		/>
		<ArticleOverlay bind:this={article} cardId={card.id} hasChat={!!thread.chat} {onReport} />
		{#if !session.confirmed}<!-- as the menu -->
		{:else if sheet.open?.kind === 'share'}<ShareSheet chat={sheet.open.chat} title={card.title} {tint} answerId={sheet.open.answerId} />
		{:else if sheet.open?.kind === 'move'}<MoveSheet chat={sheet.open.chat} />
		{:else if sheet.open?.kind === 'report'}<ReportSheet />{/if}
	</section>
{/if}

{#if held}
	{#key held.id}<HoldView card={held} icon={heldLook} line={heldLine} words={heldWords} />{/key}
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
	/* Its class is not "top", which the shell styles globally; it takes the place of the top bar, so it has its transition name. */
	.ctop {
		view-transition-name: top;
		background: var(--bg);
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
	/* Stronger than the shell's own round button. */
	.rb.gap {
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
	.room {
		flex: 1;
		min-height: 0;
		position: relative;
	}
	.body {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
	}
	/* The picture of a template runs down behind the buttons, which stay where they are and usable. */
	.deep {
		bottom: calc(-1 * var(--below));
	}
	/* Between the buttons the picture is touched and scrolled, not the empty bar. */
	:global(.tl-root:has([data-testid='tl-card-screen'] .deep) > .bottom:has(> .foot > .bar)),
	:global(.tl-root:has([data-testid='tl-card-screen'] .deep) > .bottom > .foot:has(> .bar)),
	:global(.tl-root:has([data-testid='tl-card-screen'] .deep) > .bottom > .foot > .bar) {
		pointer-events: none;
	}
	:global(.tl-root:has([data-testid='tl-card-screen'] .deep) > .bottom:has(> .foot > .bar) > :not(.foot)),
	:global(.tl-root:has([data-testid='tl-card-screen'] .deep) > .bottom > .foot > :not(.bar)),
	:global(.tl-root:has([data-testid='tl-card-screen'] .deep) > .bottom > .foot > .bar > *) {
		pointer-events: auto;
	}
	/* Kept in its size, so that it stands where it was when the picture is closed. */
	.under {
		visibility: hidden;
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
