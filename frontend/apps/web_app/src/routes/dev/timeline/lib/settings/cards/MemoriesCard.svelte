<!--
  MemoriesCard: the three newest memories and how many there are; without any, the icon of the page
  in the middle and a line that says so.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { text } from '@repo/ui';
	import { isRestrictedSession } from '@openmates/ui/src/stores/pairSessionStore';
	import type { MemoryListEntry } from '@openmates/ui/src/utils/memoryListEntries';
	import Glyph from '../../core/Glyph.svelte';
	import SettingCard from '../SettingCard.svelte';
	import { loadMemories } from '../memoryGroups';
	import { A } from '../stringsAccount';

	let known = $state<MemoryListEntry[] | null>(null);

	onMount(() => {
		if ($isRestrictedSession) return;
		loadMemories().then(
			(entries) => (known = entries),
			(error) => console.error('[timeline/settings] The Memories card could not be filled:', error)
		);
	});
</script>

{#if !$isRestrictedSession}
	<SettingCard id="settings_memories" tint="#fdf1c9" line={known === null ? undefined : known.length ? A.memories.things(known.length) : $text('settings.app_settings_memories.nothing_remembered_yet')}>
		{#snippet picture()}
			{#if known?.length === 0}
				<span class="nothing"><Glyph name="zbr" size={44} /></span>
			{:else}
				<span class="notes">{#each (known ?? []).slice(0, 3) as entry (entry.document.id)}<span>{entry.fields.title}</span>{/each}</span>
			{/if}
		{/snippet}
	</SettingCard>
{/if}

<style>
	/* The box is the same light yellow in dark mode, so the icon keeps its colour there. */
	.nothing {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		color: #8a6a00;
	}
	.notes {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 6px;
		min-width: 0;
		width: 100%;
	}
	.notes span {
		max-width: calc(100% - 22px);
		padding: 5px 11px;
		box-sizing: border-box;
		overflow: hidden;
		border-radius: 11px;
		background: white;
		color: #17191e;
		font-size: 13px;
		font-weight: 500;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.notes span:nth-child(2) {
		margin-left: 22px;
	}
	.notes span:nth-child(3) {
		margin-left: 7px;
	}
</style>
