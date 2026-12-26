<!--
  Frame: what stands around every documentation page. On a phone a bar with back, the name of the part and
  the search; on a laptop the menu with all pages at the left and the headings of the page at the right.
-->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { sections } from './data';
	import Icon from './Icon.svelte';
	import Search from './Search.svelte';

	let { children, scroller = $bindable() }: { children: Snippet; scroller?: HTMLElement } = $props();
	const path = $derived(page.url.pathname.replace(/\/$/, ''));
	const home = $derived(path === '/docs');
	const inApps = $derived(path.startsWith('/docs/apps'));
	const section = $derived(sections.find((entry) => path === `/docs/${entry.id}` || path.startsWith(`/docs/${entry.id}/`)));
	const up = $derived.by(() => {
		const parts = path.split('/');
		return parts.length > 3 ? parts.slice(0, -1).join('/') : '/docs';
	});
	const name = $derived(section?.title ?? (inApps ? 'Apps and skills' : 'Docs'));
	const headings = $derived((page.data.page?.blocks ?? []).filter((block: { kind: string }) => block.kind === 'head') as { id: string; text: string }[]);
	let searching = $state(false);

	/** The page is readable before its scripts run. From here on it also reacts. */
	let ready = $state(false);
	onMount(() => {
		ready = true;
	});
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key === '/' && !(event.target as HTMLElement).closest('input, textarea')) {
			event.preventDefault();
			searching = true;
		}
	}}
/>

<div class="docs frame" bind:this={scroller} data-testid="docs" data-ready={ready}>
	<nav class="side" aria-label="Documentation" data-testid="docs-menu">
		<a class="brand" href="/docs">Docs</a>
		<button class="find" type="button" onclick={() => (searching = true)} data-testid="docs-search-open"><Icon name="search" size={17} />Search</button>
		{#each sections as part (part.id)}
			<a class="part" href="/docs/{part.id}"><Icon name={part.icon} size={17} />{part.title}</a>
			<ul>
				{#each part.pages as entry (entry.id)}
					<li><a href={entry.href} aria-current={(entry.href === '/docs/apps' ? inApps && part.id === 'use' : path === entry.href) ? 'page' : undefined}>{entry.menu}</a></li>
				{/each}
			</ul>
		{/each}
		<a class="app" href="/">Open OpenMates</a>
	</nav>
	<div class="middle">
		{#if !home}
			<header>
				<a class="circle" href={up} aria-label="Back" data-testid="docs-back"><Icon name="back" size={21} /></a>
				<span>{name}</span>
				<button class="circle" type="button" aria-label="Search" onclick={() => (searching = true)} data-testid="docs-search-phone"><Icon name="search" size={20} /></button>
			</header>
		{:else}
			<header class="home">
				<strong>Docs</strong>
				<a class="circle" href="/" aria-label="Open OpenMates"><Icon name="close" size={20} /></a>
			</header>
			<button class="find wide" type="button" onclick={() => (searching = true)} data-testid="docs-search-home"><Icon name="search" size={20} />Search</button>
		{/if}
		<main class="column">{@render children()}</main>
	</div>
	<aside aria-label="On this page">
		{#if headings.length}
			<b>On this page</b>
			{#each headings as heading (heading.id)}<a href="#{heading.id}">{heading.text}</a>{/each}
			<a href="#in-the-code">In the code</a>
		{/if}
	</aside>
</div>
{#if searching}
	<Search onClose={() => (searching = false)} onOpen={(href) => ((searching = false), goto(href))} />
{/if}

<style>
	.frame {
		position: fixed;
		inset: 0;
		display: flex;
		align-items: flex-start;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.middle {
		flex: 1;
		width: 100%;
		max-width: 660px;
		margin: 0 auto;
		padding: max(20px, env(safe-area-inset-top)) 20px max(40px, env(safe-area-inset-bottom));
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 17px;
		font-weight: 600;
		font-size: 16px;
	}
	header strong {
		font-weight: 700;
		font-size: 25px;
	}
	.circle {
		display: grid;
		place-items: center;
		width: 46px;
		height: 46px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		line-height: 0;
	}
	.find {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 10px 15px;
		border: 1px solid var(--line);
		border-radius: 99px;
		background: var(--card);
		color: var(--mut);
		font-size: 15px;
		line-height: 1.4;
	}
	.wide {
		gap: 12px;
		margin-bottom: 17px;
		padding: 13px 18px;
		border: 0;
		box-shadow: var(--sh);
		font-size: 16.5px;
	}
	.side,
	aside {
		display: none;
	}
	@media (min-width: 1000px) {
		.side {
			position: sticky;
			top: 0;
			display: block;
			flex: none;
			width: 250px;
			height: 100dvh;
			padding: 24px 16px;
			overflow-y: auto;
			border-right: 1px solid var(--line);
		}
		.middle {
			max-width: 740px;
			padding: 44px 40px 60px;
		}
		header,
		.wide {
			display: none;
		}
		main {
			gap: 20px;
		}
	}
	@media (min-width: 1200px) {
		aside {
			position: sticky;
			top: 0;
			display: grid;
			align-content: start;
			gap: 12px;
			flex: none;
			width: 214px;
			padding: 88px 24px 0 0;
			font-size: 14.5px;
			line-height: 1.4;
		}
	}
	aside a {
		color: var(--mut);
	}
	aside a:hover {
		color: var(--bi);
	}
	.brand {
		display: block;
		padding: 0 12px 14px;
		color: var(--ink);
		font-weight: 700;
		font-size: 21px;
	}
	.part {
		display: flex;
		align-items: center;
		gap: 10px;
		margin: 20px 12px 5px;
		color: var(--ink);
		font-weight: 700;
		font-size: 15px;
	}
	.part :global(i) {
		color: var(--bi);
	}
	li a {
		display: block;
		padding: 6px 12px 6px 39px;
		border-radius: 10px;
		color: var(--ink);
		font-size: 14.5px;
		line-height: 1.4;
	}
	li a:hover {
		background: var(--code);
	}
	li a[aria-current] {
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
	}
	.app {
		display: block;
		margin: 26px 12px 10px;
		font-weight: 600;
		font-size: 15px;
	}
</style>
