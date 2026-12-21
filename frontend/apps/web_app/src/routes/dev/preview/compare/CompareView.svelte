<!--
  Side-by-side before/after review of one UI proposal (owner UI approval rule, 6 Dec 2026).
  Apple proposals can use a simulator capture for the current native screen
  and show the proposed browser fixture next to its simulator calibration.
  Flow: docs/architecture/frontend/ui-approval.md.
-->
<script lang="ts">
	import type { UiProposal, UiProposalCapture } from '@repo/ui/components/ui-proposals/types';
	import { CAPTURE_CANVAS_PADDING, DEFAULT_HEIGHT, sideUrl } from './compareConfig';

	interface Props {
		proposal: UiProposal;
		theme: 'light' | 'dark';
		width: number;
	}

	let { proposal, theme, width }: Props = $props();
	let height = $derived(proposal.height ?? DEFAULT_HEIGHT);
	// The bare preview pads its canvas by 32px per side; the frame leaves that room so the
	// component gets its full requested width and nothing is clipped.
	let frameWidth = $derived(width + 2 * CAPTURE_CANVAS_PADDING);
	let beforeSrc = $derived(proposal.before ? sideUrl(proposal.before, { theme, width }) : null);
	let afterSrc = $derived(sideUrl(proposal.after, { theme, width }));

</script>

{#snippet capture(image: UiProposalCapture, alt: string)}
	<div class="layout-capture" style:width="{frameWidth}px" style:aspect-ratio="{frameWidth} / {height}">
		<img src={image.url} {alt} style:width="{image.width * 100 / frameWidth}%"
			style:top="{(image.top ?? 0) * 100 / height}%" />
	</div>
{/snippet}

<main class="compare" data-testid="ui-compare">
	<header>
		<h1 data-testid="ui-compare-title">{proposal.title}</h1>
		{#if proposal.summary}<p data-testid="ui-compare-summary">{proposal.summary}</p>{/if}
		{#if proposal.reuses.length > 0}
			<p class="reuses" data-testid="ui-compare-reuses">Reuses: {proposal.reuses.join(', ')}</p>
		{/if}
	</header>
	<div class="sides">
		<section data-testid="ui-compare-before">
			<h2>Before: current dev build</h2>
			{#if proposal.beforeCapture}
				{@render capture(proposal.beforeCapture, 'Current layout')}
			{:else if proposal.apple?.before}
				<img src={proposal.apple.before} alt="Apple before" />
			{:else if beforeSrc}
				<iframe title="Before" src={beforeSrc} style:width="{frameWidth}px" style:height="{height}px"></iframe>
			{:else}
				<p class="empty" style:width="{frameWidth}px">New component: nothing exists yet.</p>
			{/if}
		</section>
		<section data-testid="ui-compare-after">
			<h2>After: proposal</h2>
			{#if proposal.afterCapture}
				{@render capture(proposal.afterCapture, 'Proposed layout')}
				<a href={afterSrc} class="interactive-capture" target="_blank" rel="noopener" data-sveltekit-reload>Open interactive preview</a>
			{:else}
				<iframe title="After" src={afterSrc} style:width="{frameWidth}px" style:height="{height}px"></iframe>
			{/if}
		</section>
		{#if proposal.apple?.after}
			<section data-testid="ui-compare-apple">
				<h2>Apple: simulator</h2>
				<img src={proposal.apple.after} alt="Apple after" />
			</section>
		{/if}
	</div>
</main>

<style>
	.compare {
		padding: 24px;
		font-family: var(--font-primary, system-ui, sans-serif);
		color: var(--color-font-primary, #222);
		background: var(--color-grey-0, #fff);
		min-height: 100vh;
	}
	h1 {
		font-size: var(--font-size-h3);
		margin: 0 0 6px;
	}
	h2 {
		font-size: var(--font-size-small);
		margin: 0 0 8px;
		color: var(--color-font-secondary, #666);
	}
	.reuses {
		font-size: var(--font-size-xs);
		color: var(--color-font-secondary, #666);
	}
	.sides {
		display: flex;
		flex-wrap: wrap;
		gap: 24px;
		margin-top: 16px;
	}
	.sides > section {
		max-width: 100%;
	}
	iframe,
	.empty {
		border: 1px solid var(--color-grey-30, #ddd);
		border-radius: calc(1.5 * var(--border-radius-medium));
		background: var(--color-grey-10, #f6f6f6);
		max-width: 100%;
	}
	.empty {
		padding: 24px;
		box-sizing: border-box;
	}
	img {
		display: block;
		max-height: 640px;
		max-width: min(100%, 360px);
		border-radius: calc(1.5 * var(--border-radius-medium));
		margin-bottom: 12px;
	}
	.layout-capture {
		position: relative;
		overflow: hidden;
		max-width: 100%;
		border: 1px solid var(--color-grey-30, #ddd);
		border-radius: calc(1.5 * var(--border-radius-medium));
		box-sizing: border-box;
		margin-bottom: 12px;
	}
	.layout-capture img {
		position: absolute;
		left: 50%;
		transform: translateX(-50%);
		max-height: none;
		max-width: none;
	}
	.interactive-capture {
		display: block;
		font-size: var(--font-size-small);
	}
</style>
