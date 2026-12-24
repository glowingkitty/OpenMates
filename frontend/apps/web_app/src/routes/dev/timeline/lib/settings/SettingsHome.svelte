<!--
  SettingsHome: the start page of Settings (drawing `home`): search, the person, the quick
  switches and the picture cards (`cards/list.ts`). A search shows the pages that fit.
-->
<script lang="ts">
	import { silentMode, setSilentMode } from '@openmates/ui/src/services/eventSounds';
	import { getSettingsSearchCatalog } from '@openmates/ui/src/services/searchSettingsCatalog';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import Glyph from '../core/Glyph.svelte';
	import OwnRow from '../own/OwnRow.svelte';
	import ProfilePicture from './ProfilePicture.svelte';
	import SettingGroup from './SettingGroup.svelte';
	import SettingRow from './SettingRow.svelte';
	import TogetherGroup from './TogetherGroup.svelte';
	import { openAppPage } from './appPage';
	import { CARDS } from './cards/list';
	import { findPage } from './pageList';
	import { PAGES } from './pages/list';
	import { openPage } from './place.svelte';
	import { searchPages } from './searchPages';
	import { SHOWN } from './shownAreas';
	import { S } from './strings';

	/** A card without its page is not even started: it would read data that nobody sees. */
	const cards = CARDS.filter(({ id }) => findPage(PAGES, id));
	let query = $state('');
	const hits = $derived(searchPages(PAGES, query, getSettingsSearchCatalog()));
	const username = $derived(($userProfile.username ?? '').trim());
</script>

<label class="sbx">
	<Glyph name="se" size={20} />
	<input type="search" placeholder={S.search} aria-label={S.search} bind:value={query} data-testid="tl-set-search" />
	{#if query}
		<button aria-label={S.clear} data-testid="tl-set-search-clear" onclick={() => (query = '')}><Glyph name="x" size={18} width={2.2} /></button>
	{/if}
</label>

{#if query.trim()}
	{#if hits.length}
		<SettingGroup>
			{#each hits as page (page.id)}
				<SettingRow glyph={page.glyph} title={page.title} testId="tl-set-hit" onOpen={() => openPage(page.id)} />
			{/each}
		</SettingGroup>
	{:else}
		<p class="none" data-testid="tl-set-search-none">{S.nothingFound}</p>
	{/if}
{:else}
	{#if username}
		<div class="me3" data-testid="tl-set-person"><ProfilePicture /><b>{username}</b></div>
	{/if}
	<div class="qk">
		<button aria-pressed={$silentMode} data-testid="tl-set-silent" onclick={() => setSilentMode(!$silentMode)}>
			<Glyph name={$silentMode ? 'bo' : 'be'} size={24} width={1.9} />{S.silent}
		</button>
	</div>
	<div class="sg">
		{#each cards as { id, card: Card } (id)}<Card />{/each}
	</div>
	<OwnRow />
	{#if SHOWN.together}<TogetherGroup />{/if}
	<SettingGroup heading={S.openMates} glyph="sp">
		<!-- Goes with the last page that is still missing here. The address there names
		     this page, so the browser's back returns to it. -->
		<SettingRow glyph="gr4" title={S.others} testId="tl-set-others" onOpen={() => openAppPage()} />
	</SettingGroup>
{/if}

<style>
	.sbx {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 48px;
		margin: 8px 0 18px;
		padding: 0 16px;
		border-radius: 24px;
		background: var(--btn);
		color: var(--mut);
	}
	.sbx input {
		flex: 1;
		min-width: 0;
		max-width: none;
		height: 100%;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		outline: 0;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 16px;
		appearance: none;
	}
	/* The app's own field styles draw a box, a ring and a shadow; here the pill around it does. */
	.sbx input,
	.sbx input:is(:hover, :focus, :active):not(:disabled) {
		border: 0;
		background: none;
		box-shadow: none;
	}
	.sbx input::-webkit-search-cancel-button {
		display: none;
	}
	.sbx:focus-within {
		box-shadow: 0 0 0 2px #4867cd;
	}
	.sbx button {
		color: var(--bi);
	}
	.none {
		padding: 22px 2px;
		color: var(--mut);
	}
	.me3 {
		--av-size: 52px;
		display: flex;
		align-items: center;
		gap: 13px;
	}
	.me3 b {
		flex: 1;
		min-width: 0;
		font-size: 19px;
		overflow-wrap: anywhere;
	}
	.qk {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 10px;
		margin: 18px 0 22px;
	}
	.qk button {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: 78px;
		border-radius: 20px;
		background: var(--card);
		box-shadow: inset 0 0 0 1px var(--line);
		font-size: 14px;
		font-weight: 500;
	}
	.qk [aria-pressed='true'] {
		background: #4867cd;
		box-shadow: none;
		color: white;
	}
	.sg {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 20px 14px;
		margin-bottom: 22px;
	}
	/* An upright iPad has one column with three cards in a row. */
	@media (min-width: 700px) and (max-width: 999px) {
		.sg {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
</style>
