<!--
  PlanCard: a card under Next (prototype `next`: chip with date and time, one line, where it comes
  from) or under For you (prototype `forme`: chip "Prepared" or "Idea"). What the card does not
  know is left out. A card that leads nowhere yet (a reminder without a chat) is no button.
-->
<script lang="ts">
	import type { TimelineCard } from '../core/types';
	import { go, openCard, openChatOf } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import CardPic from './CardPic.svelte';
	import { seenForYou } from './parts';

	let { card, current, name }: { card: TimelineCard; current: boolean; name: string | undefined } = $props();

	const ORIGIN_GLYPH: Partial<Record<TimelineCard['source'], string>> = {
		appointment: 'dt',
		workflow_run: 'wf',
		task: 'ta',
		chat: 'ch'
	};
	const originGlyph = $derived(ORIGIN_GLYPH[card.source]);

	/** Where a tap leads: the page of the workflow or task, an idea with its question, else the chat. */
	const open = $derived.by((): (() => void) | undefined => {
		const { source, sourceId, chatId } = card;
		if (source === 'workflow_run' && sourceId) return () => go({ view: 'workflow', workflowId: sourceId });
		if (source === 'task' && sourceId) return () => go({ view: 'task', taskId: sourceId });
		if (source === 'suggestion') return () => openCard(card.id);
		if (chatId) return () => openChatOf(chatId);
		return undefined;
	});

	/** An idea counts as seen once half of its card was on screen. */
	function seen(node: HTMLElement): { destroy(): void } | undefined {
		const id = card.sourceId;
		if (!current || card.source !== 'suggestion' || !id) return undefined;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((e) => e.isIntersecting)) return;
				observer.disconnect();
				seenForYou(id);
			},
			{ threshold: 0.5 }
		);
		observer.observe(node);
		return { destroy: () => observer.disconnect() };
	}
</script>

<svelte:element
	this={open ? 'button' : 'div'}
	class="c"
	role={open ? 'button' : 'group'}
	onclick={open}
	use:seen
	data-testid={current ? 'tl-card' : undefined}
	data-card-id={current ? card.id : undefined}
	data-state={card.state}
	data-source={card.source}
	data-time={card.time}
	style:view-transition-name={name}
>
	<span class="chipped">
		<CardPic {card} />
		{#if card.state === 'next' && card.when}
			<span class="when" data-testid={current ? 'tl-card-when' : undefined}><Glyph name="dt" size={15} width={2.2} />{card.when}</span>
		{:else if card.forYouKind === 'prepared'}
			<span class="when" data-testid={current ? 'tl-card-kind' : undefined}><Glyph name="ck" size={14} width={3} />Prepared</span>
		{:else if card.forYouKind === 'idea'}
			<span class="when id" data-testid={current ? 'tl-card-kind' : undefined}><Glyph name="sp2" size={15} />Idea</span>
		{/if}
	</span>
	<span class="t">
		{#if card.project}<ProjectIcon icon={card.project.icon} category={card.project.category} />{/if}
		<div><h3>{card.title}</h3></div>
	</span>
	{#if card.state === 'next'}
		{#if card.line}<p>{card.line}</p>{/if}
		{#if card.origin}
			<span class="why" data-testid={current ? 'tl-card-origin' : undefined}>
				{#if card.source === 'reminder'}
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4" /></svg>
				{:else if originGlyph}
					<Glyph name={originGlyph} size={14} width={2.2} />
				{/if}
				{card.origin}
			</span>
		{/if}
	{/if}
</svelte:element>
