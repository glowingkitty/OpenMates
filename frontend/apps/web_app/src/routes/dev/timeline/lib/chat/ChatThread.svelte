<!--
  ChatThread: the card's chat (prototype `.th`, picture "chat"). Real messages of the chat on
  this device, the answer streaming in live, a small line while the assistant works, the
  "done means" points (ticked only when really checked), and under the newest answer the
  message actions and the existing follow-up suggestions. Message content is drawn by the
  existing content leaf ReadOnlyMessage, so embeds, questions and markdown look as the user
  knows them. The picture of the newest answer stands between the question and the answer; it is
  there from the first moment, keeps its place on the screen while the messages load, and opens
  large when tapped. Until the question, the answer and its source have their final places only
  that picture is seen; then they appear together and nothing moves any more. The page an answer names stands below its words. Results of app skills are
  left out of the words.
-->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { embedStore, ReadOnlyMessage, text } from '@repo/ui';
	import Glyph from '../core/Glyph.svelte';
	import type { DonePoint, TimelineCard } from '../core/types';
	import { cardName, landed, openChatOf } from '../core/nav.svelte';
	import type { AnswerSource } from '../card/answered';
	import CardPic from '../timeline/CardPic.svelte';
	import { setBarSmall } from '../input/inputState.svelte';
	import { activityLine, appName, helperChats, tellsSteps, type HelperChat } from './activity';
	import { loadOlder, retryThread, thread, type ThreadMessage } from './thread.svelte';
	import MessageActions from './MessageActions.svelte';
	import { S } from './strings';
	import StepList from './StepList.svelte';
	import { hasSteps, stepsOf, type StepRow } from './stepRows';
	import ChatPicture from './ChatPicture.svelte';
	import type { CardResult } from '../card/result';
	import { picturesOf, shownWords, withoutPictures } from './words';

	let {
		card,
		glides,
		ready,
		picture,
		answerId,
		picturedEmbed,
		source,
		doneMeans,
		openedPicture,
		onPicture,
		onMessagePicture,
		onFollowUp
	}: {
		card: TimelineCard;
		/** The picture moves with the opening card; off while the result itself does. */
		glides: boolean;
		/** The picture, its answer and the source are known. */
		ready: boolean;
		/** The card has a picture for its answer. */
		picture: boolean;
		/** The answer the picture and the source belong to; undefined until it is known. */
		answerId: string | undefined;
		/** The embed shown as that picture; it is left out of the words. */
		picturedEmbed: string | undefined;
		source: AnswerSource | undefined;
		doneMeans: DonePoint[] | undefined;
		/** The picture of a message that is open or just closes; it glides instead of the answer's picture. */
		openedPicture: string | undefined;
		onPicture: () => void;
		onMessagePicture: (picture: CardResult, url: string) => void;
		onFollowUp: (text: string) => void;
	} = $props();

	let el = $state<HTMLDivElement>();
	let lastTop = 0;
	/** Size of the chat at the last scroll, to tell the user's scrolling from a new layout. */
	let lastBox = { width: 0, height: 0, content: 0 };
	let stuckToEnd = true;
	const holds = (): boolean => opening && !!box;

	/** The messages are seen. */
	let shown = $state(false);
	/** Slower than this (an embed that is not on this device yet), the words do not wait any longer. */
	const SHOW_AT_LATEST_MS = 1500;
	/** A chat that loads slower than that still gets this long to come to rest once its messages are there. */
	const REST_AT_LATEST_MS = 300;
	/** This is created at the tap, so waiting for the picture to land adds nothing to the limit. */
	const tapped = performance.now();
	let latest = 0;
	/** What stood there when the messages appeared. It keeps its place until there is a newer answer. */
	let spot = $state.raw<{ newest: string | undefined; before: string | undefined; picture: boolean } | null>(null);
	const newestDone = $derived(thread.messages.findLast((m) => m.role === 'assistant' && !m.streaming)?.id);
	const kept = $derived(spot && spot.newest === newestDone ? spot : null);
	const hasPicture = $derived(kept ? kept.picture && picture : picture);
	const pictured = $derived(hasPicture ? picturedEmbed : undefined);

	/** The picture has landed. Building the messages takes long enough to stop it on its way. */
	let arrived = $state(false);
	void landed().then(() => (arrived = true));

	type Item = { id: string; message?: ThreadMessage };
	/** One list, so that the picture stays the same element while messages arrive around it. */
	const items = $derived.by((): Item[] => {
		const all: Item[] = (arrived ? thread.messages : []).map((m) => ({ id: m.id, message: m }));
		if (!hasPicture) return all;
		const before = kept ? kept.before : (answerId ?? newestDone);
		const at = all.findIndex((i) => i.id === before);
		all.splice(at < 0 ? all.length : at, 0, { id: 'picture' });
		return all;
	});

	/** The answers' words by message id; read again when an embed of this chat arrives. */
	const answers = $derived.by(() => {
		void thread.embedTick;
		const isHere = (ref: string): boolean => !!embedStore.resolveByRef(decodeURIComponent(ref));
		const shown: Record<string, string> = {};
		for (const m of thread.messages) {
			if (m.role === 'assistant') shown[m.id] = shownWords(m.content, { pictured: m.id === answerId ? pictured : undefined, isHere });
		}
		return shown;
	});

	/** Pictures by message id: those a person sent, and those of an answer besides its main one. */
	const pictures = $derived.by(() => {
		const found: Record<string, string[]> = {};
		for (const m of thread.messages) {
			const ids = picturesOf(m.content);
			found[m.id] = m.role === 'assistant' && m.id === answerId ? ids.filter((id) => id !== pictured) : ids;
		}
		return found;
	});

	/** Room above the picture for a question of two lines. */
	const ABOVE = 92;
	/** The chat's own upper padding (`.th`). */
	const PADDING = 8;
	let box = $state<HTMLElement>();
	let end = $state<HTMLElement>();
	/** Until the user scrolls or something new is said, the picture keeps its place on the screen. */
	let opening = true;
	let placedAt = 0;
	// There from the first frame when a picture opens; measured again as soon as something stands above it.
	let spaceAbove = $state(untrack(() => (picture ? ABOVE - PADDING : 0)));
	let spaceBelow = $state(0);

	/** Puts the picture where it was in the first moment, whatever has arrived above or below it. */
	function place(): void {
		if (!el || !box || !end) return;
		const top = box.offsetTop - spaceAbove;
		spaceAbove = Math.max(0, ABOVE - top);
		const target = Math.max(0, top - ABOVE);
		spaceBelow = Math.max(0, target + el.clientHeight - (end.offsetTop - spaceAbove) - spaceAbove);
		void tick().then(() => {
			if (!el || !opening) return;
			el.scrollTop = target;
			placedAt = el.scrollTop;
			remember(placedAt);
		});
	}

	const newestAnswer = $derived(thread.messages.findLast((m) => m.role === 'assistant'));
	const busy = $derived(thread.typing || thread.messages.some((m) => m.streaming));

	/** What was done for each answer, by message id. */
	let lines = $state<Record<string, string>>({});
	/** The same step by step, also while the answer is still being worked on. */
	let steps = $state.raw<Record<string, StepRow[]>>({});
	/** Changes when an answer names another step or ends, not with every word. */
	const stepsKey = $derived(
		thread.messages
			.filter((m) => m.role === 'assistant')
			.map((m) => `${m.id}:${m.streaming}:${m.thinking}:${m.content.split('embed_id').length}`)
			.join()
	);
	$effect(() => {
		void stepsKey;
		void thread.embedTick;
		const translate = $text;
		const t = (key: string, values?: Record<string, string | number>): string => translate(key, values ? { values } : undefined);
		const told = untrack(() => thread.messages.filter((m) => m.role === 'assistant'));
		let current = true;
		for (const m of told) {
			stepsOf(m, (app) => appName(app, t)).then(
				(rows) => {
					if (!current) return;
					const line = activityLine([...new Set(rows.map((r) => r.app))], m.thinking && !m.streaming, t);
					if (line) lines[m.id] = line;
					if (rows.length > 0) steps = { ...steps, [m.id]: rows };
				},
				(error: unknown) => console.error('[timeline/chat] reading the steps failed', error)
			);
		}
		return () => (current = false);
	});

	let helpers = $state<HelperChat[]>([]);
	let showHelpers = $state(false);
	$effect(() => {
		const id = thread.chatId;
		void busy;
		if (!id) {
			helpers = [];
			return;
		}
		let current = true;
		helperChats(id).then(
			(list) => {
				if (!current) return;
				// They come after the words and stand below them; the words stay where they are.
				if (list.length > 0 && shown && !busy) stuckToEnd = false;
				helpers = list;
			},
			(error: unknown) => console.error('[timeline/chat] reading the helper chats failed', error)
		);
		return () => (current = false);
	});

	/** Something unfolds by a tap: what is above it stays, the end is not followed. */
	function letGo(): void {
		opening = false;
		stuckToEnd = false;
	}

	/** Earlier messages go above the shown ones, which stay where they are. */
	let firstShown: string | undefined;
	$effect.pre(() => {
		const first = thread.messages[0]?.id;
		const grewAbove = !!firstShown && first !== firstShown && thread.messages.some((m) => m.id === firstShown);
		firstShown = first;
		if (!el || !grewAbove || stuckToEnd || holds()) return;
		const list = el;
		const fromEnd = list.scrollHeight - list.scrollTop;
		// The browser's own correction would move the words a second time.
		list.style.overflowAnchor = 'none';
		void tick().then(() => {
			list.scrollTop = list.scrollHeight - fromEnd;
			requestAnimationFrame(() => (list.style.overflowAnchor = ''));
		});
	});

	// A chat shorter than the screen cannot be scrolled, and at the very top there is no further
	// scrolling: earlier messages then come by themselves.
	$effect(() => {
		void thread.messages.length;
		void thread.hasOlder;
		void shown;
		void readOn();
	});

	let reading = false;
	/** Reads earlier messages, once the picture has landed, until the chat can be scrolled and the reader is no longer near its top. */
	async function readOn(): Promise<void> {
		if (reading || !arrived) return;
		reading = true;
		try {
			while (el && thread.hasOlder && (el.scrollHeight <= el.clientHeight || (shown && !holds() && !stuckToEnd && el.scrollTop < 200))) {
				if (!(await loadOlder())) return;
				await tick();
			}
		} finally {
			reading = false;
		}
	}

	function onScroll(): void {
		if (!el) return;
		const top = el.scrollTop;
		// Nothing can be read yet, so this is the chat's own placing.
		if (!shown) return remember(top);
		// Only the user scrolling up lets go of the end. Words or pictures growing below do not,
		// and neither does a new window size, where the browser itself moves the position up.
		const atEnd = el.scrollHeight - top - el.clientHeight < 80;
		const reflowed =
			el.clientWidth !== lastBox.width ||
			el.clientHeight !== lastBox.height ||
			el.scrollHeight < lastBox.content;
		if (holds()) {
			// Its own placing is no scrolling.
			if (reflowed || Math.abs(top - placedAt) < 2) return remember(top);
			// From here on the user's own place counts: the end is followed only when it was reached.
			opening = false;
			stuckToEnd = atEnd;
		}
		if (!reflowed && Math.abs(top - lastTop) > 6) setBarSmall(top > lastTop && top > 40);
		if (atEnd) stuckToEnd = true;
		else if (top < lastTop && !reflowed) {
			stuckToEnd = false;
			opening = false;
		}
		// It looks for itself whether the reader is near the top. The way there may have been noted
		// already by `settle`, because messages grow while they come into view.
		void readOn();
		remember(top);
	}

	function remember(top: number): void {
		lastTop = top;
		if (el) lastBox = { width: el.clientWidth, height: el.clientHeight, content: el.scrollHeight };
	}

	/** The picture stays in place while the chat opens; afterwards the newest words stay in view. */
	function settle(): void {
		if (holds()) place();
		else if (el) {
			if (stuckToEnd) el.scrollTop = el.scrollHeight;
			// The new size is known now, so the next scrolling is the user's own.
			remember(el.scrollTop);
		}
	}

	// Shows the messages once they are all there and their size has come to rest.
	$effect(() => {
		if (shown || !thread.loaded || !arrived) return;
		const known = ready;
		latest ||= Math.max(tapped + SHOW_AT_LATEST_MS, performance.now() + REST_AT_LATEST_MS);
		const moving = busy;
		let size = -1;
		let rests = 0;
		const look = (): void => {
			if (!el) return;
			rests = el.scrollHeight === size ? rests + 1 : 0;
			size = el.scrollHeight;
			// Earlier messages of a chat shorter than the screen come above the shown ones.
			const filled = !!box || !thread.hasOlder || size > el.clientHeight;
			if ((known && filled && (moving || rests >= 2)) || performance.now() >= latest) show();
			else frame = requestAnimationFrame(look);
		};
		let frame = requestAnimationFrame(look);
		return () => cancelAnimationFrame(frame);
	});

	function show(): void {
		spot = { newest: newestDone, before: answerId ?? newestDone, picture };
		// Without a picture there is nothing to hold in place.
		if (!picture) opening = false;
		shown = true;
	}

	// A question that is sent or answered now: the chat follows the newest words.
	let known = 0;
	$effect(() => {
		const last = thread.messages.at(-1);
		const later = known > 0 && thread.messages.length > known && last?.role === 'user';
		if (thread.loaded) known = thread.messages.length;
		if (!busy && !later) return;
		if (opening) stuckToEnd = true;
		opening = false;
	});

	// The field opening below makes the chat shorter, a loading picture makes a message taller.
	$effect(() => {
		void items.length;
		void busy;
		if (!el) return;
		const sizes = new ResizeObserver(settle);
		sizes.observe(el);
		for (const child of el.children) if (!child.classList.contains('gap')) sizes.observe(child);
		return () => sizes.disconnect();
	});

	// The same when words arrive, unless the user scrolled up.
	$effect(() => {
		void items.length;
		void thread.messages.at(-1)?.content;
		queueMicrotask(settle);
	});
</script>

<div class="th" class:waits={!shown} bind:this={el} onscroll={onScroll} data-testid="tl-chat-thread">
	<div class="gap" style:height="{spaceAbove}px" aria-hidden="true"></div>
	{#if thread.error}
		<div class="err" role="alert" data-testid="tl-chat-error">
			<span>{S.loadFailed}</span>
			<button onclick={retryThread} data-testid="tl-chat-retry">{S.retry}</button>
		</div>
	{:else if thread.fetching && !hasPicture}
		<p class="sk ld" role="status" data-testid="tl-chat-loading">{S.loading}</p>
	{:else if thread.loaded && thread.messages.length === 0}
		<p class="sk" data-testid="tl-chat-empty">{S.empty}</p>
	{/if}

	{#snippet messagePictures(m: ThreadMessage)}
		{#each pictures[m.id] ?? [] as embedId (embedId)}
			<ChatPicture
				{embedId}
				tick={thread.embedTick}
				glideName={glides && openedPicture === embedId ? cardName(card.id, 'open') : undefined}
				onOpen={onMessagePicture}
			/>
		{/each}
	{/snippet}

	<!-- Its room is there from the start, so that it pushes nothing down later. -->
	{#snippet stepsLine(m: ThreadMessage)}
		{#if hasSteps(m)}
			<div class="steps" data-testid="tl-msg-steps">
				{#if steps[m.id]}<StepList steps={steps[m.id]} line={lines[m.id] ?? ''} chatId={thread.chatId ?? ''} live={m.streaming && !answers[m.id]} onToggle={letGo} />{/if}
			</div>
		{:else if tellsSteps(m)}
			<p class="sk thought" data-testid="tl-msg-steps">{lines[m.id] ?? ''}</p>
		{/if}
	{/snippet}

	{#each items as { id, message: m } (id)}
		{#if !m}
			<button
				class="pic tl-glide"
				bind:this={box}
				style:view-transition-name={glides && !openedPicture ? cardName(card.id, 'open') : undefined}
				aria-label={S.showResult}
				onclick={onPicture}
				data-testid="tl-chat-picture"
			>
				<CardPic {card} />
			</button>
		{:else if m.role === 'user'}
			{@const said = withoutPictures(m.content)}
			<div class="me" class:shows={pictures[m.id]?.length > 0} data-testid="tl-msg-user">
				{@render messagePictures(m)}
				{#if said}<ReadOnlyMessage content={said} role="user" chatId={thread.chatId ?? ''} selectable />{/if}
			</div>
		{:else if m.role === 'assistant'}
			<div class="said">
				{@render stepsLine(m)}
				{#if answers[m.id]}
					<div class="ai" data-testid="tl-msg-assistant" data-streaming={m.streaming}>
						<ReadOnlyMessage
							content={answers[m.id]}
							role="assistant"
							chatId={thread.chatId ?? ''}
							isStreaming={m.streaming}
							_embedUpdateTimestamp={thread.embedTick}
							selectable
						/>
					</div>
				{/if}
				{#if answerId && !m.streaming && pictures[m.id]?.length > 0}<div class="more">{@render messagePictures(m)}</div>{/if}
				{#if source && m.id === answerId}
					<a class="src" href={source.url} target="_blank" rel="noopener noreferrer" data-testid="tl-source">
						<Glyph name="gl" size={16} width={2} />{source.name}
					</a>
				{/if}
			</div>
		{/if}
	{/each}

	{#if busy}
		<p class="sk wk" data-testid="tl-chat-working">{S.working}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></p>
	{/if}

	{#if doneMeans && doneMeans.length > 0}
		<b class="dml">{S.doneMeans}</b>
		<div class="dm" data-testid="tl-done-means">
			{#each doneMeans as p (p.text)}
				<div>
					{#if p.checked}
						<span class="tick"><Glyph name="ck" size={13} width={3.2} /></span>
					{:else}
						<span class="op"></span>
					{/if}
					{p.text}
				</div>
			{/each}
		</div>
	{/if}

	{#if helpers.length > 0}
		<button class="sk hl" aria-expanded={showHelpers} data-testid="tl-helpers" onclick={() => (showHelpers = !showHelpers)}>
			{helpers.length === 1 ? S.helper : S.helpers(helpers.length)}
		</button>
		{#if showHelpers}
			<div class="fu">
				{#each helpers as h (h.id)}
					<button data-testid="tl-helper" onclick={() => openChatOf(h.id)}>{h.title || S.helperUntitled}</button>
				{/each}
			</div>
		{/if}
	{/if}

	{#if newestAnswer && !busy}
		<MessageActions message={newestAnswer} />
	{/if}

	{#if !busy && thread.followUps.length > 0}
		<div class="fu" data-testid="tl-follow-ups">
			{#each thread.followUps as f (f)}
				<button data-testid="tl-follow-up" onclick={() => onFollowUp(f)}>{f}</button>
			{/each}
		</div>
	{/if}
	<div class="gap" bind:this={end} style:height="{spaceBelow}px" aria-hidden="true"></div>
</div>

<style>
	.th {
		/* The app sets its paragraphs heavier; here words have the normal weight. */
		--font-weight-p: 400;
		flex: 1;
		overflow-y: auto;
		padding: 8px 18px 18px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		max-width: 760px;
		width: 100%;
		margin: 0 auto;
		box-sizing: border-box;
		scrollbar-width: none;
		overflow-anchor: none;
		position: relative;
	}
	.pic {
		display: block;
		width: 100%;
		max-width: 520px;
		aspect-ratio: 1.6;
		position: relative;
		overflow: hidden;
		padding: 0;
		border-radius: 16px;
		box-shadow: inset 0 0 0 1px var(--line);
		flex: none;
	}
	.pic > :global(.pic) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		aspect-ratio: auto;
		border-radius: inherit;
	}
	/* Laid out already, so that their places are final when they are seen. */
	.waits > :global(:not(.pic, .gap, .err, .ld)) {
		visibility: hidden;
		opacity: 0;
	}
	.th:not(.waits) > :global(*) {
		transition: opacity 0.16s ease-out;
	}
	/* The two spacers are not rows of the chat: they take no gap of their own. */
	.gap {
		flex: none;
	}
	.gap:first-child {
		margin-bottom: -14px;
	}
	.gap:last-child {
		margin-top: -14px;
	}
	.said {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.src {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		margin: -10px 0;
		color: var(--bi);
		font-size: 14.5px;
		font-weight: 500;
		text-decoration: none;
	}
	.me {
		align-self: flex-end;
		background: var(--btn);
		color: var(--bi);
		border-radius: 20px 20px 6px 20px;
		padding: 11px 16px;
		max-width: 80%;
	}
	/* As wide as its picture; the words stand close below it. */
	.shows {
		box-sizing: border-box;
		width: min(80%, 340px);
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.more {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 520px;
	}
	/* The app keeps two lines free in every text area; a question of one line needs one. */
	.me :global(.ProseMirror) {
		min-height: 0;
	}
	/* Embed previews have a fixed width of 300px, wider than 80% of a phone. */
	.me:has(:global(.unified-embed-preview)) {
		max-width: 100%;
		box-sizing: border-box;
	}
	.ai {
		color: var(--ink);
		line-height: 1.5;
	}
	.sk {
		color: var(--mut);
		font-size: 14px;
		margin: 0;
	}
	.steps {
		min-height: 40px;
	}
	.thought {
		min-height: 20px;
		min-height: 1lh;
	}
	.wk {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.dots {
		display: inline-flex;
		gap: 3px;
	}
	.dots i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--main-a);
		animation: dot 1.2s infinite;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.18s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.36s;
	}
	@keyframes dot {
		0%,
		60%,
		100% {
			transform: none;
			opacity: 0.45;
		}
		30% {
			transform: translateY(-4px);
			opacity: 1;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.dots i {
			animation: none;
		}
		.th:not(.waits) > :global(*) {
			transition: none;
		}
	}
	.hl {
		align-self: flex-start;
		min-height: 44px;
		margin: -10px 0;
	}
	.err {
		color: var(--askt);
		background: var(--ask);
		border-radius: 16px;
		padding: 6px 6px 6px 16px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.err button {
		color: inherit;
		font-weight: 600;
		min-height: 44px;
		padding: 0 12px;
	}
	.dml {
		font-weight: 600;
		margin-bottom: -6px;
	}
	.dm {
		display: grid;
		gap: 10px;
		background: var(--card);
		border-radius: 20px;
		padding: 15px 18px;
		box-shadow: inset 0 0 0 1px var(--line);
	}
	.dm div {
		display: flex;
		gap: 10px;
		align-items: center;
	}
	.tick {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--okb);
		color: var(--ok);
		display: grid;
		place-items: center;
		flex: none;
	}
	.op {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		border: 2px solid var(--mut);
		box-sizing: border-box;
		flex: none;
	}
	.fu {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	.fu button {
		background: var(--btn);
		color: var(--bi);
		border-radius: 16px;
		padding: 0 15px;
		min-height: 44px;
		font-size: 15px;
		font-weight: 500;
		text-align: left;
	}
	:global(.split) .th {
		border-right: 1px solid var(--line);
		max-width: none;
	}
</style>
