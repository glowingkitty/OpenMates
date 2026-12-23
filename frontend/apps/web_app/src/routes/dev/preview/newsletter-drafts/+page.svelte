<!--
    Newsletter drafts preview (TASK-1604): the three email designs for the
    "Apple app beta and 40C3" issue, side by side at phone and desktop width,
    with the plain-text part each one sends.

    The HTML files in ./drafts are rendered by the real email pipeline
    (backend/scripts/send_newsletter.py --render-to ... --design <design>), so
    this page shows exactly what the test emails contain. Dev-only route.
-->
<script lang="ts">
	import classicHtml from './drafts/a-classic.html?raw';
	import gradientHtml from './drafts/b-gradient.html?raw';
	import matesHtml from './drafts/c-mates.html?raw';
	import classicText from './drafts/a-classic.txt?raw';
	import gradientText from './drafts/b-gradient.txt?raw';
	import matesText from './drafts/c-mates.txt?raw';

	const drafts = [
		{
			id: 'a',
			name: 'Draft A · Classic',
			summary: 'Our existing newsletter template: grey content card, orange button, blue footer.',
			html: classicHtml,
			text: classicText
		},
		{
			id: 'b',
			name: 'Draft B · Gradient',
			summary: 'Dark navy page, OpenMates gradient hero, app-coloured section cards and icon tiles.',
			html: gradientHtml,
			text: gradientText
		},
		{
			id: 'c',
			name: 'Draft C · Mates',
			summary: 'Light page with the app colour stripe, full gradient cards and a grid of app tiles (dark-mode aware).',
			html: matesHtml,
			text: matesText
		}
	];

	let width = $state<'phone' | 'desktop'>('desktop');
	let showText = $state(false);
</script>

<svelte:head>
	<title>Newsletter drafts · dev preview</title>
</svelte:head>

<main class="drafts" data-testid="newsletter-drafts">
	<header class="drafts-header">
		<h1>Newsletter drafts: iPhone/iPad beta, what's new, 40C3</h1>
		<p>Three designs of the same issue, rendered by the real email pipeline. Test emails only, nothing sent to subscribers.</p>
		<div class="controls">
			<button type="button" class:active={width === 'phone'} onclick={() => (width = 'phone')} data-testid="newsletter-drafts-phone">Phone (390px)</button>
			<button type="button" class:active={width === 'desktop'} onclick={() => (width = 'desktop')} data-testid="newsletter-drafts-desktop">Desktop (680px)</button>
			<button type="button" class:active={showText} onclick={() => (showText = !showText)} data-testid="newsletter-drafts-text">Plain text</button>
		</div>
	</header>

	<section class="columns">
		{#each drafts as draft (draft.id)}
			<article class="draft" data-testid="newsletter-draft-{draft.id}">
				<h2>{draft.name}</h2>
				<p class="summary">{draft.summary}</p>
				{#if showText}
					<pre class="plain" data-testid="newsletter-draft-{draft.id}-text">{draft.text}</pre>
				{:else}
					<iframe
						title={draft.name}
						srcdoc={draft.html}
						sandbox="allow-popups allow-popups-to-escape-sandbox"
						style:width={width === 'phone' ? '390px' : '680px'}
						data-testid="newsletter-draft-{draft.id}-frame"
					></iframe>
				{/if}
			</article>
		{/each}
	</section>
</main>

<style>
	.drafts {
		padding: 24px;
		font-family: var(--font-primary, sans-serif);
		color: var(--color-font-primary);
		background: var(--color-grey-0);
		min-height: 100vh;
	}

	.drafts-header h1 {
		margin: 0 0 8px;
		font-size: var(--font-size-xl);
	}

	.drafts-header p {
		margin: 0 0 16px;
		color: var(--color-font-secondary);
	}

	.controls {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 24px;
	}

	.controls button {
		padding: 8px 14px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-grey-30);
		background: var(--color-grey-10);
		color: var(--color-font-primary);
		cursor: pointer;
	}

	.controls button.active {
		background: var(--color-button-primary);
		border-color: var(--color-button-primary);
		color: var(--color-font-button);
	}

	.columns {
		display: flex;
		gap: 24px;
		overflow-x: auto;
		align-items: flex-start;
	}

	.draft h2 {
		margin: 0 0 4px;
		font-size: var(--font-size-h3);
	}

	.summary {
		margin: 0 0 12px;
		max-width: 680px;
		font-size: var(--font-size-small);
		color: var(--color-font-secondary);
	}

	.draft {
		min-width: 0;
		max-width: 100%;
	}

	iframe {
		max-width: 100%;
		height: 2600px;
		border: 1px solid var(--color-grey-30);
		border-radius: var(--radius-5);
		background: var(--color-grey-0);
	}

	.plain {
		width: 480px;
		max-width: 100%;
		box-sizing: border-box;
		white-space: pre-wrap;
		font-size: var(--font-size-xs);
		line-height: 1.5;
		padding: 16px;
		border-radius: var(--radius-5);
		background: var(--color-grey-10);
	}

	@media (max-width: 760px) {
		.drafts {
			padding: 16px;
		}

		.columns {
			flex-direction: column;
		}
	}
</style>
