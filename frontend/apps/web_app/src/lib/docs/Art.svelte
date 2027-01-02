<!-- Art: draws the picture of a page from pictures.ts. The same picture serves the card and the page. -->
<script lang="ts">
	import InfoPicture from '../../routes/dev/timeline/lib/pictures/info/InfoPicture.svelte';
	import { normal as recipe } from '../../routes/dev/timeline/lib/pictures/info/templates/recipe.examples';
	import { normal as yesno } from '../../routes/dev/timeline/lib/pictures/info/templates/yesno.examples';
	import AppDot from './AppDot.svelte';
	import Bubble from './Bubble.svelte';
	import Icon from './Icon.svelte';
	import { PICTURES } from './pictures';

	let { id }: { id: string } = $props();
	const picture = $derived(PICTURES[id]);
	const examples = { recipe, yesno };
	/** `web.*search*()` -> pieces, the ones between stars in colour. */
	const pieces = (line: string) => line.split('*').map((words, index) => ({ words, strong: index % 2 === 1 }));
</script>

{#snippet answer(template: keyof typeof examples)}
	<div class="answer"><InfoPicture picture={examples[template]} size="card" /></div>
{/snippet}

<div class="art {picture?.kind}" aria-hidden="true" inert>
	{#if picture?.kind === 'bubble'}
		<Bubble mine ground="var(--card)">{picture.words}{#if picture.mark}&nbsp;<span class="mark">{picture.mark}</span>{/if}</Bubble>
	{:else if picture?.kind === 'code'}
		<div class="paper mono">{#each picture.lines as line (line)}<div>{#each pieces(line) as piece, i (i)}<span class:strong={piece.strong}>{piece.words}</span>{/each}</div>{/each}</div>
	{:else if picture?.kind === 'list'}
		<div class="paper rows">{#each picture.items as item (item.words)}<div><Icon name={item.icon} size={18} />{item.words}</div>{/each}</div>
	{:else if picture?.kind === 'way'}
		{#each picture.icons as icon, i (icon)}{#if i}<span class="dash"></span>{/if}<span class="round"><Icon name={icon} size={21} /></span>{/each}
	{:else if picture?.kind === 'secret'}
		<div class="paper secret"><Icon name="lock" size={26} /><div class="mono">{#each picture.lines as line (line)}<div>{line}</div>{/each}</div></div>
	{:else if picture?.kind === 'number'}
		<div class="paper number"><Icon name={picture.icon} size={20} /><strong>{picture.big}</strong><small>{picture.small}</small></div>
	{:else if picture?.kind === 'dots'}
		{#each picture.apps as entry (entry.app)}<AppDot app={entry.app} icon={entry.icon} size={36} />{/each}
	{:else if picture?.kind === 'call'}
		<div class="paper bar"><p>{picture.words}</p><i class="glow"></i></div>
	{:else if picture?.kind === 'answer'}
		{@render answer(picture.template)}
	{:else if picture?.kind === 'answers'}
		{@render answer('yesno')}{@render answer('recipe')}
	{/if}
</div>

<style>
	.art {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
		color: var(--bi);
		line-height: 1.4;
	}
	.bubble {
		padding-inline: 12px;
	}
	.bubble > :global(.bubble) {
		font-size: 14px;
	}
	.mark {
		padding: 2px 5px;
		border-radius: 6px;
		background: var(--btn);
		color: var(--bi);
		font: 600 11px var(--mono);
		white-space: nowrap;
	}
	.paper {
		padding: 11px 14px;
		border-radius: 14px;
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--sh);
		font-size: 13.5px;
	}
	.mono {
		font: 500 12.5px/1.5 var(--mono);
	}
	.strong {
		color: var(--bi);
		font-weight: 700;
	}
	.rows {
		display: grid;
		gap: 8px;
	}
	.rows > div,
	.secret {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.rows :global(i) {
		color: var(--warm);
	}
	.secret :global(i) {
		color: var(--ok);
	}
	.secret .mono {
		color: var(--mut);
	}
	.number {
		display: grid;
		gap: 2px;
	}
	.number :global(i) {
		color: var(--bi);
	}
	.number strong {
		font-weight: 700;
		font-size: 19px;
	}
	.number small {
		color: var(--mut);
		font-size: 12px;
	}
	/* Three steps have to fit on the narrowest card of a phone. */
	.way {
		gap: 6px;
	}
	.round {
		display: grid;
		place-items: center;
		flex: none;
		width: 38px;
		height: 38px;
		border-radius: 50%;
		background: var(--card);
		box-shadow: var(--sh);
		line-height: 0;
	}
	.dash {
		width: 9px;
		height: 2px;
		border-radius: 2px;
		background: currentColor;
		opacity: 0.45;
	}
	.dots {
		flex-wrap: wrap;
		width: 130px;
	}
	.bar {
		position: relative;
		width: 138px;
		height: 84px;
		overflow: hidden;
	}
	.bar p {
		font-weight: 500;
		font-size: 12.5px;
		line-height: 1.3;
	}
	.glow {
		position: absolute;
		inset: auto -8% -28px;
		height: 60px;
		opacity: 0.8;
		background:
			radial-gradient(closest-side, #80c8f5, transparent) 0 0 / 40% 100% no-repeat,
			radial-gradient(closest-side, #6f95f5, transparent) 38% 0 / 42% 100% no-repeat,
			radial-gradient(closest-side, #ff8fa3, transparent) 72% 0 / 40% 100% no-repeat,
			radial-gradient(closest-side, #ffcc73, transparent) 100% 0 / 36% 100% no-repeat;
	}
	/* The picture fills the nearest positioned box, so this has to be one. */
	.answer {
		position: relative;
		width: 128px;
		height: 80px;
		overflow: hidden;
		border-radius: 13px;
		box-shadow: var(--sh);
	}
	.answers {
		flex-direction: column;
		gap: 7px;
	}
	.answers .answer {
		width: 77px;
		height: 48px;
		border-radius: 9px;
	}
</style>
