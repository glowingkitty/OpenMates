<!--
  HoldView: the halfway view while a card's picture is held or pinched (prototype `.hold`,
  picture "hold"): picture, title and line, and "done means" with ticks only for points that
  were really checked. Letting go (or a tap) closes it.
-->
<script lang="ts">
	import { ReadOnlyMessage } from '@repo/ui';
	import Glyph from '../core/Glyph.svelte';
	import type { DonePoint, TimelineCard } from '../core/types';
	import { S } from './strings';

	let {
		card,
		doneMeans,
		line,
		words,
		onRelease
	}: {
		card: TimelineCard;
		doneMeans: DonePoint[] | undefined;
		line: string | undefined;
		/** Beginning of the answer, for a card without a picture. */
		words: string | undefined;
		onRelease: () => void;
	} = $props();
</script>

<svelte:window onpointerup={onRelease} onpointercancel={onRelease} />

<button class="hold" data-testid="tl-hold" aria-label={S.back} onclick={onRelease}>
	<div class="o">
		{#if card.picture?.url}
			<span class="pic" style:background-image="url({card.picture.url})"></span>
		{/if}
		<div class="t">
			<b>{card.title}</b>
			{#if line}<span>{line}</span>{/if}
		</div>
		{#if words}
			<div class="w" data-testid="tl-hold-words">
				<ReadOnlyMessage content={words} role="assistant" chatId={card.chatId ?? ''} />
			</div>
		{/if}
		{#if doneMeans && doneMeans.length > 0}
			<div class="dm">
				<b>{S.doneMeans}</b>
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
	</div>
</button>

<style>
	.hold {
		position: fixed;
		inset: 0;
		z-index: 70;
		background: color-mix(in srgb, var(--bg) 72%, transparent);
		display: grid;
		place-items: center;
		padding: 14px;
		backdrop-filter: blur(3px);
		width: 100%;
	}
	.o {
		max-width: 520px;
		width: 100%;
		background: var(--card);
		border-radius: 26px;
		box-shadow: var(--sh);
		overflow: hidden;
		padding-bottom: 14px;
		display: grid;
		gap: 10px;
		text-align: left;
	}
	.pic {
		display: block;
		aspect-ratio: 1.6;
		background-size: cover;
		background-position: center;
	}
	.w {
		--font-weight-p: 400;
		max-height: 9em;
		overflow: hidden;
		padding: 0 16px;
		line-height: 1.5;
	}
	.t {
		display: grid;
		gap: 2px;
		padding: 6px 16px 0;
	}
	.t b {
		font-weight: 600;
		font-size: 17px;
	}
	.t span {
		color: var(--mut);
		font-size: 14px;
	}
	.dm {
		display: grid;
		gap: 10px;
		padding: 6px 16px 0;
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
		flex: none;
	}
</style>
