<!--
  IdeaCard: an idea to ask under "For you" (design: first-steps/index.html, `.idea`): one emoji on a
  soft colour, or the app's icon in white, and below it "Ask:" with the question in at most two
  lines. A tap sends the question; while it is on its way, the running dots take the place of "Ask:"
  and the card cannot be tapped again. Its test id is not that of a chat's card: the menu of a held
  card and the notices look for those.
-->
<script lang="ts">
	import type { TimelineCard } from '../core/types';
	import { forYou } from '../data/forYou.svelte';
	import { askIdea, ideas } from '../data/ideas.svelte';
	import { lookOf } from '../data/ideasToAsk';
	import { CannotAddError } from '../input/composerSend';
	import { showToast } from '../input/inputState.svelte';
	import { S as INPUT } from '../input/strings';
	import PlanCard from '../timeline/PlanCard.svelte';

	let { card, current, name }: { card: TimelineCard; current: boolean; name: string | undefined } = $props();
	const id = $derived(card.sourceId ?? '');
	const look = $derived(lookOf(id));
	/** Where the card stands in the section, for the way it comes in. */
	const place = $derived(forYou.cards.findIndex((c) => c.id === card.id));
	/** The privacy check before a send can take a while; the running dots stand there until then. */
	const sending = $derived(ideas.sending.has(id));

	async function ask(): Promise<void> {
		try {
			await askIdea(id);
		} catch (error) {
			console.error('[timeline ideas] The question of an idea was not sent', error);
			showToast(error instanceof CannotAddError ? error.message : INPUT.notSentElsewhere, true);
		}
	}
</script>

{#if card.question}
	<!-- A daily inspiration, when they are switched on: it opens with its question. -->
	<PlanCard {card} {current} {name} />
{:else}
	<button
		class="c"
		onclick={() => void ask()}
		disabled={sending}
		aria-busy={sending}
		data-testid={current ? 'tl-idea' : undefined}
		data-card-id={current ? card.id : undefined}
		data-state={card.state}
		data-source={card.source}
		data-place={place}
		style:view-transition-name={name}
		style:transition="none"
	>
		<span class="pp" class:app={!look} style:background={look?.colour} aria-hidden="true" data-testid={current ? 'tl-idea-picture' : undefined}>
			{#if look}{look.emoji}{:else}<i></i>{/if}
		</span>
		<h3>{#if sending}<span class="dots" data-testid={current ? 'tl-idea-sending' : undefined}><i></i><i></i><i></i></span>{:else}<em>{ideas.label}</em>{/if} {card.title}</h3>
	</button>
{/if}

<style>
	button:disabled {
		opacity: 1;
		cursor: default;
	}
	.pp {
		display: flex;
		align-items: center;
		justify-content: center;
		aspect-ratio: 1.6;
		border-radius: 18px;
		font-size: 58px;
		line-height: 1.4;
		color: #17191e;
	}
	.app {
		background: var(--color-app-ai);
	}
	.app i {
		width: 58px;
		height: 58px;
		background: #fff;
		mask: var(--icon-url-ai) center / contain no-repeat;
	}
	/* Stronger than the title of other cards (timeline.css): the room for a question is measured for this size. */
	:global(.tl-root) .c h3 {
		font-size: 14.5px;
		font-weight: 500;
		line-height: 1.35;
		margin-top: 8px;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.dots {
		margin-right: 4px;
		vertical-align: middle;
	}
	em {
		font-style: normal;
		font-weight: 700;
		color: #3450b8;
	}
	:global(.tl-root.dark) em {
		color: #9fb3ff;
	}
</style>
