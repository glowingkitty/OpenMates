<!--
  StepList: what was done for one answer (prototype `.ag`). Closed it is one line, "Used Web and
  Images" with the apps' icons; a tap unfolds one row per step with what it found. While the answer
  has no words yet, the steps stand open and the running one has moving dots; with the first word
  they fold into the line, so words that can be read are never moved.
  figma-visual-proof: not-required (built from the design approved by the owner; compared with the pictures of the browser test)
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import AppDot from './AppDot.svelte';
	import StepTile from './StepTile.svelte';
	import type { StepFound } from './stepFound';
	import { findsOf, type StepFinds, type StepRow } from './stepRows';
	import { S } from './stepStrings';

	let {
		steps,
		line,
		chatId,
		live,
		onToggle
	}: {
		steps: StepRow[];
		/** "Used Web and Images", in the current app's own words. */
		line: string;
		chatId: string;
		/** The answer is being worked on and has no words yet. */
		live: boolean;
		/** The person unfolds or folds the list; the chat keeps its place. */
		onToggle: () => void;
	} = $props();

	let open = $state(false);
	const shows = $derived(live || open);
	const apps = $derived([...new Set(steps.map((s) => s.app))]);

	let finds = $state.raw<Record<string, StepFinds>>({});
	const done = $derived(steps.filter((s) => s.state === 'done').map((s) => s.id).join());
	$effect(() => {
		if (!shows || !done) return;
		const reading = new AbortController();
		const rows = untrack(() => steps.filter((s) => s.state === 'done' && !finds[s.id]));
		for (const row of rows) {
			findsOf(row, chatId, reading.signal, document.documentElement.lang || undefined).then(
				(found) => {
					if (!reading.signal.aborted) finds = { ...finds, [row.id]: found };
				},
				(error: unknown) => console.error('[timeline/chat] reading what a step found failed', error)
			);
		}
		return () => reading.abort();
	});

	/** The common full view opens what is announced this way (card/EmbedOverlay.svelte). */
	function show(embedId: string, embedType: string): void {
		document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: { embedId, embedType } }));
	}

	function showFound(row: StepRow, found: StepFound): void {
		if (found.embedId && found.type) show(found.embedId, found.type);
		else show(row.id, row.type);
	}
	const canShow = (row: StepRow, found: StepFound): boolean => !!found.embedId || row.opens;
</script>

{#snippet one(row: StepRow, found: StepFound)}
	<span class="pic"><StepTile {found} app={row.app} /></span>
	<span class="words"><b>{found.title}</b>{#if found.detail}<small>{found.detail}</small>{/if}</span>
{/snippet}

<div class="ag" data-testid="tl-steps" data-open={shows}>
	{#if !live}
		<button
			class="agl"
			aria-expanded={open}
			onclick={() => {
				onToggle();
				open = !open;
			}}
			data-testid="tl-steps-line"
		>
			<span class="ags">{#each apps.slice(0, 3) as app (app)}<span><AppDot {app} size={25} /></span>{/each}</span>
			<span class="said">{line}</span>
			<Glyph name={open ? 'cu' : 'd'} size={17} width={2.4} />
		</button>
	{/if}
	{#if shows}
		<ol>
			{#each steps as row (row.id)}
				{@const found = finds[row.id]}
				<li class:er={row.state === 'failed'} data-testid="tl-step" data-state={row.state} data-app={row.app}>
					<AppDot app={row.app} />
					<div class="what">
						{#if row.opens}
							<button class="s" onclick={() => show(row.id, row.type)} data-testid="tl-step-open">{row.sentence}</button>
						{:else}
							<p class="s">{row.sentence}{#if row.state === 'running'}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>{/if}</p>
						{/if}
						{#if row.state === 'running' && !row.content.target}
							<div class="bnd" aria-hidden="true"><span class="pic wait"></span><span class="words wait"><i></i><i></i></span></div>
						{:else if found && found.shown.length > 0}
							<div class="bnd">
								{#if found.shown[0].look === 'thing'}
									{@const thing = found.shown[0]}
									{#if canShow(row, thing)}
										<button class="bx" onclick={() => showFound(row, thing)} data-testid="tl-step-found">{@render one(row, thing)}</button>
									{:else}
										<div class="bx" data-testid="tl-step-found">{@render one(row, thing)}</div>
									{/if}
								{:else}
									{#each found.shown as thing, n (n)}
										<button
											class="bpc"
											class:wide={thing.look === 'video'}
											disabled={!canShow(row, thing)}
											aria-label={thing.title || S.result(n + 1)}
											onclick={() => showFound(row, thing)}
											data-testid="tl-step-found"
										><StepTile found={thing} app={row.app} /></button>
									{/each}
								{/if}
								{#if found.more > 0 && row.opens}
									<button class="more" aria-label={S.showAll} onclick={() => show(row.id, row.type)} data-testid="tl-step-more">+{found.more}</button>
								{/if}
							</div>
						{/if}
					</div>
				</li>
			{/each}
		</ol>
	{/if}
</div>

<style>
	.agl {
		display: flex;
		align-items: center;
		gap: 9px;
		max-width: 100%;
		min-height: 40px;
		color: var(--mut);
		font-size: 15px;
		font-weight: 500;
		text-align: left;
	}
	.agl > :global(svg) {
		flex: none;
	}
	.ags {
		display: flex;
		flex: none;
	}
	.ags span {
		border-radius: 50%;
		box-shadow: 0 0 0 2px var(--bg);
	}
	.ags span + span {
		margin-left: -6px;
	}
	.said {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	ol {
		list-style: none;
		margin: 0;
		padding: 7px 0 0;
	}
	li {
		display: grid;
		grid-template-columns: 30px minmax(0, 1fr);
		gap: 12px;
		position: relative;
		padding-bottom: 19px;
	}
	li:last-child {
		padding-bottom: 6px;
	}
	li:not(:last-child)::before {
		content: '';
		position: absolute;
		left: 14px;
		top: 35px;
		bottom: -1px;
		width: 2px;
		border-radius: 1px;
		background: var(--line);
	}
	.s {
		display: flex;
		align-items: center;
		gap: 9px;
		min-height: 30px;
		margin: 0;
		font-size: 15.5px;
		font-weight: 500;
		line-height: 1.3;
		color: var(--ink);
		text-align: left;
	}
	.er .s {
		color: var(--mut);
	}
	.er > :global(i) {
		filter: grayscale(1);
		opacity: 0.55;
	}
	.bnd {
		display: flex;
		gap: 8px;
		align-items: center;
		height: 68px;
		margin-top: 5px;
	}
	.bx {
		display: flex;
		flex: 1;
		gap: 12px;
		align-items: center;
		min-width: 0;
		height: 68px;
		text-align: left;
		color: var(--ink);
	}
	.pic {
		width: 96px;
		height: 68px;
		flex: none;
	}
	.words {
		flex: 1;
		min-width: 0;
	}
	.words b,
	.words small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.words b {
		font-size: 16px;
		font-weight: 600;
		line-height: 1.25;
	}
	.words small {
		margin-top: 2px;
		font-size: 14px;
		line-height: 1.3;
		color: var(--mut);
	}
	/* On the phone the detail takes a second row, so its end, the price, is not cut. */
	@media (max-width: 699px) {
		.words small {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			white-space: normal;
		}
	}
	.bpc {
		flex: 1;
		min-width: 0;
		height: 68px;
	}
	.wide {
		flex: 0 0 121px;
	}
	.more {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		flex: none;
		background: var(--btn);
		color: var(--bi);
		font-size: 15px;
		font-weight: 600;
	}
	.pic.wait {
		border-radius: 14px;
		background: var(--btn);
		opacity: 0.7;
	}
	.words.wait {
		display: grid;
		gap: 9px;
	}
	.words.wait i {
		height: 10px;
		border-radius: 5px;
		background: var(--btn);
		opacity: 0.7;
	}
	.words.wait i:last-child {
		width: 60%;
	}
	.dots {
		display: inline-flex;
		flex: none;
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
		animation-delay: 0.15s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.3s;
	}
	@keyframes dot {
		0%,
		60%,
		100% {
			opacity: 0.35;
			transform: none;
		}
		30% {
			opacity: 1;
			transform: translateY(-3px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.dots i {
			animation: none;
		}
	}
</style>
