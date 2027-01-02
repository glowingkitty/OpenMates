<!-- Search: all pages, apps and skills, by the words in them. The list of pages is loaded with the first search. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import AppDot from './AppDot.svelte';
	import { entryOf } from './data';
	import Icon from './Icon.svelte';
	import { askServer, offered } from './live.svelte';
	import { find, type Hit } from './search';

	let { onClose, onOpen }: { onClose: () => void; onOpen: (href: string) => void } = $props();
	let dialog: HTMLDialogElement;
	let words = $state('');
	let texts = $state<{ slug: string; title: string; content: string }[]>([]);
	let failed = $state(false);

	onMount(() => {
		dialog.showModal();
		void askServer();
		fetch('/generated/docs/search.json')
			.then((response) => (response.ok ? response.json() : Promise.reject(new Error(`search.json: ${response.status}`))))
			.then((data) => (texts = data.searchIndex))
			.catch((error) => {
				console.error('[docs] The search could not be loaded:', error);
				failed = true;
			});
	});
	const hits = $derived<Hit[]>(find(words, texts, offered()));
	const icon = (hit: Hit) => entryOf(hit.href)?.section.icon ?? 'book';
</script>

<!-- Escape closes at once; by itself a filled search field would only be emptied by the first press. -->
<dialog
	class="docs"
	bind:this={dialog}
	onclose={onClose}
	onkeydown={(event) => {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		dialog.close();
	}}
	aria-label="Search the documentation"
	data-testid="docs-search"
>
	<form
		onsubmit={(event) => {
			event.preventDefault();
			if (hits[0]) onOpen(hits[0].href);
		}}
	>
		<Icon name="search" size={20} />
		<!-- svelte-ignore a11y_autofocus -->
		<input type="search" placeholder="Search" aria-label="Search" autocomplete="off" autofocus bind:value={words} data-testid="docs-search-field" />
		<button type="button" aria-label="Close" onclick={() => dialog.close()}><Icon name="close" size={18} /></button>
	</form>
	<ul aria-live="polite">
		{#each hits as hit (hit.href)}
			<li>
				<a href={hit.href} onclick={(event) => (event.preventDefault(), onOpen(hit.href))} data-testid="docs-hit">
					{#if hit.app}<AppDot app={hit.app.id} icon={hit.app.icon} size={36} />{:else}<Icon name={icon(hit)} size={24} />{/if}
					<span>{hit.title}<small>{hit.line}</small></span>
				</a>
			</li>
		{:else}
			{#if failed}<li class="none">The search could not be loaded.</li>{:else if words.trim().length > 1 && texts.length}<li class="none">Nothing found.</li>{/if}
		{/each}
	</ul>
</dialog>

<style>
	dialog {
		position: fixed;
		inset: 0;
		box-sizing: border-box;
		width: min(620px, 100vw);
		max-width: none;
		height: min(640px, 100dvh);
		max-height: none;
		margin: auto;
		padding: 16px;
		border: 0;
		border-radius: 28px;
		box-shadow: var(--sh);
		overflow-y: auto;
	}
	@media (max-width: 700px) {
		dialog {
			height: 100dvh;
			border-radius: 0;
		}
	}
	dialog::backdrop {
		background: rgba(20, 26, 50, 0.4);
	}
	form {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 6px 6px 6px 18px;
		border-radius: 99px;
		background: var(--btn);
		color: var(--bi);
	}
	/* The app's own look of a field, also on hover and focus, would draw a second one inside the search. */
	form input {
		all: unset;
		flex: 1;
		min-width: 0;
		border: 0 !important;
		background: none !important;
		box-shadow: none !important;
		color: var(--ink);
		font-size: 17px;
	}
	input::-webkit-search-cancel-button {
		display: none;
	}
	button {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px !important;
	}
	a,
	.none {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 13px 8px;
		border-bottom: 1px solid var(--line);
	}
	.none {
		border: 0;
		color: var(--mut);
	}
	span {
		flex: 1;
		color: var(--ink);
		font-weight: 600;
		font-size: 16.5px;
		line-height: 1.3;
	}
	small {
		display: block;
		overflow: hidden;
		color: var(--mut);
		font-weight: 400;
		font-size: 14.5px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	@media (max-width: 640px) {
		dialog {
			width: 100vw;
			height: 100dvh;
			border-radius: 0;
			padding-top: max(16px, env(safe-area-inset-top));
		}
	}
</style>
