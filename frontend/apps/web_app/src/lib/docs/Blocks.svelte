<!-- Blocks: the parts of a page in their order. The words come from the Markdown in docs/. -->
<script lang="ts">
	import CodeBlock from './CodeBlock.svelte';
	import { entryOf } from './data';
	import Html from './Html.svelte';
	import Icon from './Icon.svelte';
	import Rows from './Rows.svelte';
	import Show from './Show.svelte';
	import Tile from './Tile.svelte';
	import type { Block } from './types';

	let { blocks }: { blocks: Block[] } = $props();
	/** "1.7 to 2.7 s" -> where the bar starts and how long it is, on a scale of ten seconds. */
	const span = (value = '') => {
		const [from, to] = value.split(' to ').map(parseFloat);
		return `left: ${from * 10}%; width: ${(to - from) * 10}%`;
	};
</script>

{#each blocks as block, index (index)}
	{#if block.kind === 'head'}
		<h2 id={block.id}>{#if block.icon}<Icon name={block.icon} size={22} />{/if}{block.text}</h2>
	{:else if block.kind === 'text'}
		<p><Html html={block.html} /></p>
	{:else if block.kind === 'note'}
		<div class="note" role="note"><Icon name="warning" size={22} /><span><Html html={block.html} /></span></div>
	{:else if block.kind === 'code'}
		<CodeBlock parts={block.parts} shell={block.shell} />
	{:else if block.kind === 'rows'}
		<Rows items={block.items} />
	{:else if block.kind === 'steps'}
		<ol data-testid="docs-steps">
			{#each block.items as step, at (step.title)}
				<li>
					<span class="mark"><span class="circle">{#if step.icon}<Icon name={step.icon} size={22} />{:else}{at + 1}{/if}</span></span>
					<div class="step"><strong>{step.title}</strong>{#if step.text}<p><Html html={step.text} /></p>{/if}{#if step.show}<div class="show"><Show name={step.show} /></div>{/if}</div>
				</li>
			{/each}
		</ol>
	{:else if block.kind === 'facts'}
		<div class="facts">{#each block.items as fact (fact.title)}<div class="fact">{#if fact.icon}<Icon name={fact.icon} size={24} />{/if}<strong>{fact.title}</strong><span><Html html={fact.text} /></span></div>{/each}</div>
	{:else if block.kind === 'bars'}
		<div class="bars">{#each block.items as bar (bar.title)}<div><p><b>{bar.title}</b><span>{bar.value}</span></p><div class="track"><i style={span(bar.value)}></i></div>{#if bar.text}<small><Html html={bar.text} /></small>{/if}</div>{/each}</div>
	{:else if block.kind === 'links'}
		<div class="two">
			{#each block.items as link (link.href)}
				{@const entry = entryOf(link.href)}
				{#if entry}<Tile id="{entry.section.id}/{entry.page.id}" href={link.href} title={entry.page.menu} tint={entry.page.tint} />{:else}<a class="other" href={link.href}><Icon name="open" size={18} />{link.title}</a>{/if}
			{/each}
		</div>
	{/if}
{/each}

<style>
	h2 + :global(p) {
		margin-top: -6px;
	}
	ol {
		margin-top: 6px;
	}
	li {
		display: grid;
		grid-template-columns: 44px minmax(0, 1fr);
		gap: 14px;
	}
	.mark {
		display: grid;
		grid-template-rows: 44px 1fr;
		justify-items: center;
	}
	.circle {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		line-height: 0;
	}
	li:not(:last-child) .mark::after {
		content: '';
		width: 2px;
		background: var(--line);
	}
	.step {
		padding: 3px 0 26px;
	}
	li:last-child .step {
		padding-bottom: 4px;
	}
	.step strong {
		display: block;
		font-weight: 600;
		font-size: 18px;
		line-height: 1.3;
	}
	.step p {
		margin-top: 3px;
		color: var(--mut);
		font-size: 16px;
		line-height: 1.5;
	}
	.show {
		margin-top: 13px;
	}
	.note {
		display: flex;
		gap: 13px;
		padding: 15px 17px;
		border-radius: 20px;
		background: var(--p4);
		font-size: 16px;
		line-height: 1.5;
	}
	.facts {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 13px;
	}
	.fact {
		padding: 17px 18px;
		border-radius: 22px;
		background: var(--card);
		box-shadow: var(--sh);
	}
	.fact :global(i) {
		color: var(--bi);
	}
	.fact strong {
		display: block;
		margin-top: 5px;
		font-weight: 700;
		font-size: 25px;
		line-height: 1.15;
	}
	.fact span {
		display: block;
		margin-top: 3px;
		color: var(--mut);
		font-size: 15px;
		line-height: 1.35;
	}
	.bars {
		display: grid;
		gap: 17px;
	}
	.bars p {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		font-size: 16px;
	}
	.bars p span,
	.bars small {
		color: var(--mut);
	}
	.track {
		position: relative;
		height: 14px;
		margin-top: 5px;
		border-radius: 14px;
		background: var(--btn);
	}
	.track i {
		position: absolute;
		inset-block: 0;
		border-radius: 14px;
		background: #4867cd;
	}
	.other {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 14px 16px;
		border-radius: 20px;
		background: var(--btn);
		font-weight: 600;
		font-size: 16px;
		line-height: 1.35;
	}
</style>
