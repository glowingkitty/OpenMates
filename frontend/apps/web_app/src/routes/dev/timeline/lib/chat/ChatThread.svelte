<!--
  ChatThread: the card's chat (prototype `.th`, picture "chat"). Real messages of the chat on
  this device, the answer streaming in live, a small line while the assistant works, the
  "done means" points (ticked only when really checked), and under the newest answer the
  message actions and the existing follow-up suggestions. Message content is drawn by the
  existing content leaf ReadOnlyMessage, so embeds, questions and markdown look as the user
  knows them. Tapping the picture opens the result (prototype: chat -> vis).
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { ReadOnlyMessage, text } from '@repo/ui';
	import Glyph from '../core/Glyph.svelte';
	import type { DonePoint } from '../core/types';
	import { openChatOf } from '../core/nav.svelte';
	import { setBarSmall } from '../input/inputState.svelte';
	import { activityLine, appsUsed, helperChats, type HelperChat } from './activity';
	import { loadOlder, thread } from './thread.svelte';
	import MessageActions from './MessageActions.svelte';
	import { S } from './strings';

	let {
		pictureUrl,
		doneMeans,
		onPicture,
		onFollowUp
	}: {
		pictureUrl: string | undefined;
		doneMeans: DonePoint[] | undefined;
		onPicture: () => void;
		onFollowUp: (text: string) => void;
	} = $props();

	let el = $state<HTMLDivElement>();
	let lastTop = 0;
	/** Size of the chat at the last scroll, to tell the user's scrolling from a new layout. */
	let lastBox = { width: 0, height: 0, content: 0 };
	let stuckToEnd = true;

	const newestAnswer = $derived(thread.messages.findLast((m) => m.role === 'assistant'));
	const busy = $derived(thread.typing || thread.messages.some((m) => m.streaming));

	/** What was done for each answer, by message id. */
	let lines = $state<Record<string, string>>({});
	$effect(() => {
		const t = $text;
		const answers = thread.messages.filter((m) => m.role === 'assistant' && !m.streaming);
		let current = true;
		for (const m of answers) {
			appsUsed(m).then(
				(apps) => {
					const line = activityLine(apps, m.thinking, t);
					if (current && line) lines[m.id] = line;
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
				if (current) helpers = list;
			},
			(error: unknown) => console.error('[timeline/chat] reading the helper chats failed', error)
		);
		return () => (current = false);
	});

	/** Earlier messages go above the shown ones, which stay where they are. */
	let firstShown: string | undefined;
	$effect.pre(() => {
		const first = thread.messages[0]?.id;
		const grewAbove = !!firstShown && first !== firstShown && thread.messages.some((m) => m.id === firstShown);
		firstShown = first;
		if (!el || !grewAbove || stuckToEnd) return;
		const box = el;
		const fromEnd = box.scrollHeight - box.scrollTop;
		// The browser's own correction would move the words a second time.
		box.style.overflowAnchor = 'none';
		void tick().then(() => {
			box.scrollTop = box.scrollHeight - fromEnd;
			requestAnimationFrame(() => (box.style.overflowAnchor = ''));
		});
	});

	// A chat shorter than the screen cannot be scrolled, so its earlier messages come by themselves.
	$effect(() => {
		void thread.messages.length;
		void fillScreen();
	});

	/** Goes on until the chat can be scrolled; a page that arrives cannot ask for the next one itself. */
	async function fillScreen(): Promise<void> {
		while (el && thread.hasOlder && el.scrollHeight <= el.clientHeight) {
			if (!(await loadOlder())) return;
			await tick();
		}
	}

	function onScroll(): void {
		if (!el) return;
		const top = el.scrollTop;
		if (Math.abs(top - lastTop) > 6) setBarSmall(top > lastTop && top > 40);
		// Only the user scrolling up lets go of the end. Words or pictures growing below do not,
		// and neither does a new window size, where the browser itself moves the position up.
		const atEnd = el.scrollHeight - top - el.clientHeight < 80;
		const reflowed =
			el.clientWidth !== lastBox.width ||
			el.clientHeight !== lastBox.height ||
			el.scrollHeight < lastBox.content;
		if (atEnd) stuckToEnd = true;
		else if (top < lastTop && !reflowed) stuckToEnd = false;
		if (top < lastTop && top < 200 && !reflowed) void loadOlder();
		lastTop = top;
		lastBox = { width: el.clientWidth, height: el.clientHeight, content: el.scrollHeight };
	}

	// The field opening below makes the chat shorter, a loading picture makes a message taller;
	// the newest words stay in view either way.
	$effect(() => {
		void thread.messages.length;
		void busy;
		if (!el) return;
		const box = el;
		const sizes = new ResizeObserver(() => {
			if (stuckToEnd) box.scrollTop = box.scrollHeight;
		});
		sizes.observe(box);
		for (const child of box.children) sizes.observe(child);
		return () => sizes.disconnect();
	});

	// Keep the newest words in view while the answer streams, unless the user scrolled up.
	$effect(() => {
		void thread.messages.length;
		void thread.messages.at(-1)?.content;
		if (el && stuckToEnd) queueMicrotask(() => el && (el.scrollTop = el.scrollHeight));
	});
</script>

<div class="th" bind:this={el} onscroll={onScroll} data-testid="tl-chat-thread">
	{#if thread.error}
		<p class="err" role="alert" data-testid="tl-chat-error">{S.loadFailed}: {thread.error}</p>
	{:else if thread.fetching}
		<p class="sk" role="status" data-testid="tl-chat-loading">{S.loading}</p>
	{:else if thread.loaded && thread.messages.length === 0}
		<p class="sk">{S.empty}</p>
	{/if}

	{#each thread.messages as m (m.id)}
		{#if m.role === 'user'}
			<div class="me" data-testid="tl-msg-user">
				<ReadOnlyMessage content={m.content} role="user" chatId={thread.chatId ?? ''} selectable />
			</div>
		{:else if m.role === 'assistant'}
			{#if lines[m.id]}<p class="sk" data-testid="tl-msg-steps">{lines[m.id]}</p>{/if}
			<div class="ai" data-testid="tl-msg-assistant" data-streaming={m.streaming}>
				<ReadOnlyMessage
					content={m.content}
					role="assistant"
					chatId={thread.chatId ?? ''}
					isStreaming={m.streaming}
					_embedUpdateTimestamp={thread.embedTick}
					selectable
				/>
			</div>
		{/if}
	{/each}

	{#if busy}
		<p class="sk wk" data-testid="tl-chat-working">{S.working}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></p>
	{/if}

	{#if pictureUrl}
		<button class="pic" style:background-image="url({pictureUrl})" aria-label={S.showResult} data-testid="tl-chat-picture" onclick={onPicture}></button>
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
	}
	.pic {
		display: block;
		width: 100%;
		max-width: 520px;
		aspect-ratio: 1.6;
		background-size: cover;
		background-position: center;
		border-radius: 16px;
		box-shadow: inset 0 0 0 1px var(--line);
		flex: none;
	}
	.me {
		align-self: flex-end;
		background: var(--btn);
		color: var(--bi);
		border-radius: 20px 20px 6px 20px;
		padding: 11px 16px;
		max-width: 80%;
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
		padding: 12px 16px;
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
