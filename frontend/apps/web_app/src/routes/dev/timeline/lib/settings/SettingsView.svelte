<!--
  SettingsView: Settings as a view of its own (drawing `settings()`): the start page with its
  picture cards, or one page. On a laptop and a sideways iPad both stand side by side, and the
  right side shows Look until a page is chosen. Back closes the page first (`place.svelte.ts`).
-->
<script lang="ts">
	import { setContext } from 'svelte';
	import { loadQuery } from '../shell/urlState';
	import LeafHost from './leaf/LeafHost.svelte';
	import SettingsHome from './SettingsHome.svelte';
	import { findPage } from './pageList';
	import { PAGES } from './pages/list';
	import { settingsPlace } from './place.svelte';
	import { S } from './strings';
	import './settings.css';

	// `?view=settings&set=<address>` opens a page directly, once.
	const asked = loadQuery.get('set');
	if (asked) {
		loadQuery.delete('set');
		settingsPlace.page = findPage(PAGES, asked)?.id ?? '';
	}

	/** Room for both side by side; an upright iPad has one column. */
	const BESIDE = 1000;
	let width = $state(window.innerWidth);
	const lap = $derived(width >= BESIDE);
	const page = $derived(findPage(PAGES, settingsPlace.page) ?? (lap ? findPage(PAGES, 'interface') : undefined));
	$effect(() => {
		settingsPlace.beside = lap;
	});
	/** The page beside the cards, for the card that opened it (SettingCard). */
	setContext('tl-settings-shown', () => (lap ? page?.id : undefined));
</script>

<svelte:window bind:innerWidth={width} />

{#snippet open()}
	{#if page}
		{#key page.id}
			<div class="tl-set page" data-testid="tl-settings-page" data-page={page.id}>
				<div class="in">
					{#if page.leaf}
						<LeafHost route={page.id} />
					{:else}
					{#await page.load() then { default: Page }}
						<Page />
					{:catch error}
						<p role="alert" data-testid="tl-settings-page-error">{S.pageFailed(String(error))}</p>
					{/await}
					{/if}
				</div>
			</div>
		{/key}
	{/if}
{/snippet}

{#if lap}
	<div class="set2" data-testid="tl-settings">
		<div class="tl-set home"><div class="in"><SettingsHome /></div></div>
		{@render open()}
	</div>
{:else}
	<div class="one" data-testid="tl-settings">
		{#if page}{@render open()}{:else}<div class="tl-set"><div class="in"><SettingsHome /></div></div>{/if}
	</div>
{/if}

<style>
	.one {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	.set2 {
		flex: 1;
		display: grid;
		grid-template-columns: 452px minmax(0, 1fr);
		min-height: 0;
	}
	.set2 :is(.home, .page) .in {
		width: auto;
		padding: 0 28px 40px;
	}
	.set2 .page {
		border-left: 1px solid var(--line);
	}
	.set2 .page .in {
		max-width: 640px;
		margin: 0 auto;
	}
</style>
