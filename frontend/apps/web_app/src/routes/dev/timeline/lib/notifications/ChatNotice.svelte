<!--
  ChatNotice: a chat has something new or needs an answer (design: notifications.js, `ask` and
  `done`). Its picture as on the timeline, the project's icon and the title, one line, and a round
  button to reply. When an answer is needed the picture has the orange edge and the line is the
  question itself. A tap opens the card.
-->
<script lang="ts">
	import type { Notification } from '@openmates/ui/src/stores/notificationStore';
	import type { TimelineCard } from '../core/types';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { nav } from '../core/nav.svelte';
	import { cardById, chatLook } from '../data/cards.svelte';
	import CardPic from '../timeline/CardPic.svelte';
	import RepeatCount from './RepeatCount.svelte';
	import { S } from './strings';

	let {
		notice,
		chatId,
		onOpen,
		onReply
	}: { notice: Notification; chatId: string; onOpen: () => void; onReply: () => void } = $props();

	const known = $derived(cardById(chatId));
	const title = $derived(known?.title || notice.chatTitle || notice.title || '');
	/** Not among the loaded cards: the picture is made from what the notice itself says. */
	const card = $derived<TimelineCard>(
		known ?? { id: chatId, source: 'chat', state: 'done', title, chatId, time: 0 }
	);
	const asks = $derived(card.state === 'needs_you');
	const line = $derived((asks && (card.question?.heading || card.question?.text)) || notice.message);
	const look = $derived(card.project ?? chatLook(chatId) ?? (notice.category ? { category: notice.category } : undefined));
</script>

<div class="ntf" class:q={asks} role="status" data-testid="chat-notification" data-chat-id={chatId}>
	<span class="npc"><CardPic {card} /></span>
	<button class="nx3" onclick={onOpen} data-testid="tl-notice-open">
		<b>
			{#if look}<ProjectIcon icon={'icon' in look ? look.icon : undefined} category={look.category} />{/if}
			<span class="t" data-testid="notification-title">{title}</span>
			<RepeatCount count={notice.count} />
		</b>
		<span class="l" data-testid="notification-message">{line}</span>
	</button>
	<!-- During a call the bar with the text field is not there. -->
	{#if !nav.inCall}
		<button
			class="nrd"
			aria-label={asks ? S.answer : S.reply}
			onclick={onReply}
			data-testid="notification-reply-button"><Glyph name="re2" size={21} width={2.1} /></button
		>
	{/if}
</div>

<style>
	.npc {
		width: 94px;
		border-radius: 16px;
		flex: none;
	}
	.q .npc {
		box-shadow: 0 0 0 2.5px var(--askb);
	}
	.nx3 {
		display: block;
		flex: 1;
		--pi-size: 20px;
		--pi-radius: 6px;
	}
	b {
		display: flex;
		gap: 7px;
		align-items: center;
		font-size: 16px;
		font-weight: 600;
		line-height: 1.25;
	}
	.t {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.l {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		font-size: 14.5px;
		line-height: 1.3;
		color: var(--mut);
		margin-top: 2px;
		overflow-wrap: anywhere;
	}
	.q .l {
		-webkit-line-clamp: 3;
		line-clamp: 3;
		color: var(--askt);
		font-weight: 500;
	}
	.nrd {
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
		margin-right: 3px;
	}
</style>
