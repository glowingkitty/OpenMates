<!--
  DrawerPanel: the one conversation with the orchestrator, pulled up from the bottom
  (prototype `talk()`, pictures talk, tkcall, sw, tkdark, L_talk). Up .42 s
  cubic-bezier(.2,.8,.2,1), down .35 s (View Transition `talk`). Everything the user said or
  typed and every answer, across calls and days; the last answer is the largest, with
  "In this answer" (max 3 cards) and "Say it again". Mounted by
  ConversationDrawer while `nav.drawer`; `bottom` tells it where the bar begins.
-->
<script lang="ts">
	import { get } from 'svelte/store';
	import { ReadOnlyMessage } from '@repo/ui';
	import { assistantSpeechController } from '@openmates/ui/src/services/assistantSpeechController';
	import { replayLastAnswer } from '@openmates/ui/src/services/voiceCallWaiting';
	import { localChatTitle } from '@openmates/ui/src/services/chatOrchestrationNavigation';
	import { openResultMenu } from '../chat/resultMenu.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { glide, nav, openCard, go } from '../core/nav.svelte';
	import {
		answerConsent,
		conversation,
		markConsentAsked,
		type AnswerCard,
		type ConversationItem
	} from './api.svelte';
	import { call } from './callLink';
	import { lastAnswer } from './items';
	import { S } from './strings';

	let list: HTMLDivElement | undefined = $state();
	/** Height of the bar below; the drawer, and a result opened from it, end above it. */
	let { bottom = $bindable(150) }: { bottom?: number } = $props();
	let titles = $state<Record<string, string | null>>({});
	let sayError = $state<string | null>(null);

	const last = $derived(lastAnswer(conversation.items));
	const inCall = $derived(call.status === 'live' || call.status === 'connecting');
	/** In a call, words not yet in the conversation are shown at its end. */
	const live = $derived(
		inCall && call.line && call.line !== last?.text.slice(0, call.line.length) ? call.line : ''
	);
	const askConsent = $derived(
		conversation.consentAvailable &&
			!!conversation.chatId &&
			(conversation.consent === 'unknown' || conversation.consent === 'asked')
	);

	$effect(() => {
		if (askConsent) markConsentAsked();
	});

	// Titles of the cards: the chat's current decrypted title on this device.
	$effect(() => {
		for (const item of conversation.items) {
			if (item.kind !== 'answer') continue;
			for (const card of item.cards) {
				if (card.chatId in titles) continue;
				titles[card.chatId] = card.title;
				void localChatTitle(card.chatId).then(
					(t) => {
						if (t) titles[card.chatId] = t;
					},
					(error: unknown) => console.error('[timeline/conversation] card title', error)
				);
			}
		}
	});

	// Newest at the bottom: keep the end in view when it opens and when words arrive.
	$effect(() => {
		void conversation.items.length;
		void live;
		void last?.text;
		if (list) list.scrollTop = list.scrollHeight;
	});

	// The drawer ends where the bottom bar begins (in a call it slides 26 px under its corner).
	$effect(() => {
		void inCall;
		const el = document.querySelector<HTMLElement>(
			'[data-testid="tl-call-bar"], [data-testid="tl-bottom"]'
		);
		if (!el) return;
		const measure = () => (bottom = el.offsetHeight - (inCall ? 26 : 0));
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	});

	function close(): void {
		glide(() => (nav.drawer = false));
	}

	function cardState(card: AnswerCard): { text: string; mark: 'ask' | 'run' | 'done' | null } {
		if (card.action === 'changed') return { text: S.changed, mark: null };
		if (card.action === 'talked_about') return { text: S.talkedAbout, mark: null };
		if (card.action === 'waiting_for_user') return { text: S.needsInput, mark: 'ask' };
		if (card.action === 'finished') return { text: S.done, mark: 'done' };
		return { text: S.running, mark: 'run' };
	}

	function openFromConversation(chatId: string): void {
		nav.drawer = false;
		openCard(chatId);
	}

	function goProject(projectId: string | null): void {
		nav.drawer = false;
		go({ view: 'timeline', project: projectId });
	}

	async function sayAgain(item: Extract<ConversationItem, { kind: 'answer' }>): Promise<void> {
		sayError = null;
		try {
			if (inCall) {
				if (!(await replayLastAnswer(assistantSpeechController))) sayError = S.readFailed;
				return;
			}
			const chatId = conversation.chatId;
			if (!chatId) return;
			await assistantSpeechController.request(chatId, item.id, item.markdown);
			const state = get(assistantSpeechController.player) as { status?: string };
			if (state.status === 'error') sayError = S.readFailed;
		} catch (error) {
			console.error('[timeline/conversation] reading aloud failed', error);
			sayError = S.readFailed;
		}
	}
</script>

<button type="button" class="tveil" data-testid="tl-conversation-veil" aria-label={S.close} onclick={close}
></button>
<section class="talk" aria-label={S.region} data-testid="tl-conversation" style:bottom="{bottom}px">
	<button type="button" class="grab" data-testid="tl-conversation-grab" aria-label={S.close} onclick={close}
		><i></i></button
	>
	<div class="tks" bind:this={list} data-testid="tl-conversation-items">
		{#if !conversation.loaded}
			<p class="tkd">…</p>
		{:else if conversation.items.length === 0 && !live}
			<p class="tkd" data-testid="tl-conversation-empty">{S.empty}</p>
		{/if}
		{#each conversation.items as item (item.id)}
			{#if item.kind === 'divider'}
				<p class="tkd" data-testid="tl-conversation-divider">{item.text}</p>
			{:else if item.kind === 'user'}
				<div class="me" class:files={item.withFiles} data-testid="tl-conversation-user">
					{#if item.withFiles}
						<ReadOnlyMessage content={item.markdown} role="user" chatId={conversation.chatId ?? ''} selectable on:message-embed-click={(e) => openResultMenu(e.detail, item.id)} />
					{:else}{item.text}{/if}
				</div>
			{:else if item.kind === 'switch'}
				<button type="button" class="tkp" data-testid="tl-conversation-switch" onclick={() => goProject(item.projectId)}>
					<i class="hi"><Glyph name="al" size={19} /></i>{item.projectId ? S.switchedTo(item.name) : S.backToAll}
				</button>
			{:else}
				{@const isLast = item === last && !live}
				<div class="tka" class:last={isLast} data-testid="tl-conversation-answer" data-last={isLast}>
					{#if item.rich}
						<div class="rich"><ReadOnlyMessage content={item.markdown} role="assistant" chatId={conversation.chatId ?? ''} selectable on:message-embed-click={(e) => openResultMenu(e.detail, item.id)} /></div>
					{:else}<p>{item.text}</p>{/if}
					{#if item.cards.length}
						<small class="tkl">{S.inThisAnswer}</small>
						{#each item.cards as card (card.chatId)}
							{@const st = cardState(card)}
							<button
								type="button"
								class="tkc"
								data-card-id={card.chatId}
								onclick={() => openFromConversation(card.chatId)}
								data-testid="tl-conversation-card"
							>
								<span class="txt"><b>{titles[card.chatId] ?? card.title ?? ''}</b><small>{st.text}</small></span>
								{#if st.mark === 'ask'}<em class="qm">?</em>
								{:else if st.mark === 'run'}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
								{:else if st.mark === 'done'}<span class="tick" aria-hidden="true"><Glyph name="ck" size={16} width={2.8} /></span>{/if}
							</button>
						{/each}
					{/if}
					{#if isLast && !item.rich}
						<button type="button" class="say2" data-testid="tl-conversation-say-again" onclick={() => void sayAgain(item)}>
							<Glyph name="ply" size={20} />{S.sayAgain}
						</button>
						{#if sayError}<small class="err">{sayError}</small>{/if}
					{/if}
				</div>
			{/if}
		{/each}
		{#if live}
			<div class={call.speaker === 'assistant' ? 'tka last' : 'me'} data-testid="tl-conversation-live">{live}</div>
		{/if}
		{#if askConsent && conversation.loaded}
			<div class="tka consent" data-testid="tl-conversation-consent">
				<p>{S.consentQuestion}</p>
				<small class="tkl">{S.consentNote}</small>
				<div class="yn">
					<button type="button" class="say2" data-testid="tl-consent-yes" disabled={conversation.busy} onclick={() => void answerConsent(true)}>{S.consentYes}</button>
					<button type="button" class="say2" data-testid="tl-consent-no" disabled={conversation.busy} onclick={() => void answerConsent(false)}>{S.consentNo}</button>
				</div>
			</div>
		{/if}
		{#if conversation.error}
			<p class="tkd err" data-testid="tl-conversation-error" role="alert">{conversation.error}</p>
		{/if}
	</div>
</section>

<style>
	/*
	 * The app page keeps strips for Safari's toolbars above everything at the window's edges
	 * (app.html, coloured in shell.css): 12 px at the bottom, 1 px at the top. While the
	 * conversation is open they must not cut into the veil and the bar.
	 */
	:global(html body:has(.tl-root.tl-root .talk) .safari-browser-tint-sampler) {
		--tl-edge-top: transparent;
		--tl-edge-bottom: transparent;
	}
	.tveil {
		position: fixed;
		inset: 0;
		background: var(--veil, rgba(20, 26, 50, 0.35));
		z-index: 19;
		width: 100%;
		view-transition-name: veil;
	}
	.talk {
		position: fixed;
		left: 0;
		right: 0;
		top: 92px;
		z-index: 20;
		background: var(--card);
		border-radius: 30px 30px 0 0;
		display: flex;
		flex-direction: column;
		padding-top: 8px;
		view-transition-name: talk;
		box-shadow: 0 -10px 34px rgba(38, 52, 110, 0.2);
	}
	:global(.tl-root.lap) .talk {
		width: 640px;
		margin: 0 auto;
		top: 70px;
		border-radius: 30px;
	}
	.grab {
		display: grid;
		place-items: center;
		width: 90px;
		height: 22px;
		margin: 0 auto;
		flex: none;
		position: relative;
		z-index: 5;
	}
	.grab i {
		width: 40px;
		height: 5px;
		border-radius: 3px;
		background: var(--mut);
		opacity: 0.45;
	}
	.tks {
		flex: 1;
		overflow-y: auto;
		scrollbar-width: none;
		padding: 6px 20px 34px;
		display: flex;
		flex-direction: column;
		gap: 12px;
		overscroll-behavior: contain;
	}
	.tks > :first-child {
		margin-top: auto;
	}
	.tkd {
		text-align: center;
		font-size: 13.5px;
		color: var(--mut);
		padding-top: 10px;
	}
	.tkd.err,
	.err {
		color: var(--askt);
	}
	.me {
		align-self: flex-end;
		background: var(--btn);
		border-radius: 20px 20px 6px 20px;
		padding: 11px 16px;
		max-width: 80%;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	/* A picture or file is drawn by the app's own message part, which sets its own spaces. */
	.me.files {
		white-space: normal;
		/* The part is 300 px wide: with these edges it fits a phone of 360 px. */
		max-width: 100%;
		padding: 11px 8px;
	}
	.tka {
		display: flex;
		flex-direction: column;
		gap: 9px;
		align-items: flex-start;
		max-width: 94%;
	}
	.rich {
		width: 100%;
	}
	.tka p {
		line-height: 1.45;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.tka.last p,
	.tka.last {
		font-size: 20px;
		line-height: 1.35;
		font-weight: 500;
	}
	.tkl {
		font-size: 13.5px;
		color: var(--mut);
		margin-bottom: -3px;
		font-weight: 400;
	}
	.tkc {
		display: flex;
		gap: 12px;
		align-items: center;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 18px;
		padding: 6px 14px 6px 6px;
		min-height: 62px;
		width: 100%;
		max-width: 330px;
		text-align: left;
	}
	.tkc .txt {
		flex: 1;
		padding-left: 8px;
	}
	.tkc b {
		display: block;
		font-weight: 600;
		font-size: 15px;
	}
	.tkc small {
		color: var(--mut);
		font-size: 13.5px;
	}
	.qm {
		font-style: normal;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		background: var(--qm, #c84a12);
		color: var(--on-qm, #fff);
		display: grid;
		place-items: center;
		font-size: 14px;
		font-weight: 700;
		flex: none;
	}
	.tick {
		width: 26px;
		height: 26px;
		border-radius: 50%;
		background: var(--okb);
		color: var(--ok);
		display: grid;
		place-items: center;
		flex: none;
	}
	.dots {
		display: flex;
		gap: 3px;
		flex: none;
	}
	.dots i {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--dot);
		animation: b 1.2s infinite;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.2s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.4s;
	}
	@keyframes b {
		0%,
		60%,
		100% {
			transform: none;
			opacity: 0.45;
		}
		30% {
			transform: translateY(-3px);
			opacity: 1;
		}
	}
	.say2 {
		display: flex;
		gap: 8px;
		align-items: center;
		height: 44px;
		padding: 0 16px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		font-size: 15px;
	}
	.tkp {
		align-self: center;
		display: flex;
		gap: 9px;
		align-items: center;
		min-height: 44px;
		font-weight: 600;
		font-size: 15px;
		color: var(--ink);
	}
	.hi {
		display: inline-grid;
		place-items: center;
		color: var(--bi);
	}
	.consent p {
		font-size: 20px;
		line-height: 1.35;
		font-weight: 500;
	}
	.yn {
		display: flex;
		gap: 10px;
	}
	.yn .say2 {
		padding: 0 22px;
	}
	:global(::view-transition-old(talk):only-child) {
		animation: tl-tdn 0.35s ease-in both;
	}
	:global(::view-transition-new(talk):only-child) {
		animation: tl-tup 0.42s cubic-bezier(0.2, 0.8, 0.2, 1) both;
	}
	:global(::view-transition-group(talk)) {
		z-index: 8;
	}
	/*
	 * The veil fades in and out as a layer of its own, above the top bar (else at 9, shell.css) and
	 * below the panel and the three buttons, so the top bar darkens with the page and not in one step.
	 */
	:global(:root:has(.tl-root)::view-transition-group(top)) {
		z-index: 6;
	}
	:global(::view-transition-group(veil)) {
		z-index: 7;
	}
	:global(::view-transition-old(veil):only-child) {
		animation: tl-veil-out 0.35s ease both;
	}
	:global(::view-transition-new(veil):only-child) {
		animation: tl-veil-in 0.3s ease both;
	}
	@keyframes -global-tl-veil-out {
		to {
			opacity: 0;
		}
	}
	@keyframes -global-tl-veil-in {
		from {
			opacity: 0;
		}
	}
	@keyframes -global-tl-tup {
		from {
			transform: translateY(100%);
		}
	}
	@keyframes -global-tl-tdn {
		to {
			transform: translateY(100%);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		:global(::view-transition-old(talk)),
		:global(::view-transition-new(talk)),
		:global(::view-transition-old(veil):only-child),
		:global(::view-transition-new(veil):only-child) {
			animation: none;
		}
	}
</style>
