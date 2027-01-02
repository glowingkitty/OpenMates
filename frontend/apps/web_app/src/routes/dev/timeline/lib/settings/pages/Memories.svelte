<!--
  Memories: what the AI knows about the person, by app (drawing `PG.memories`). Reading happens on
  this device; writing and deleting open the current app's page.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { text } from '@repo/ui';
	import { authStore } from '@openmates/ui/src/stores/authStore';
	import { isRestrictedSession } from '@openmates/ui/src/stores/pairSessionStore';
	import { appSkillsStore } from '@openmates/ui/src/stores/appSkillsStore';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { openAppPage } from '../appPage';
	import { ALL_MEMORIES } from '../leaf/leafRoutes';
	import { groupMemories, loadMemories, type MemoryGroup } from '../memoryGroups';
	import { A } from '../stringsAccount';

	const M = A.memories;
	const GROUNDS = ['#fdf1c9', '#dcefe6', '#fbe3e0', '#dfe7fb'];
	const apps = appSkillsStore.getState().apps;
	let groups = $state<MemoryGroup[] | null>(null);
	let failed = $state(false);

	const nameOf = (id: string): string => {
		const key = apps[id]?.name_translation_key;
		return id ? (key ? $text(key) : id) : M.other;
	};

	async function load(): Promise<void> {
		failed = false;
		try {
			groups = groupMemories(await loadMemories());
		} catch (error) {
			failed = true;
			console.error('[timeline/settings] The memories could not be loaded:', error);
		}
	}
	onMount(() => {
		if ($isRestrictedSession) return;
		// A visitor has no memories stored; the list below still shows what there is to find.
		if ($authStore.isAuthenticated) void load();
		else groups = [];
	});
</script>

{#if $isRestrictedSession}
	<p class="say" data-testid="tl-set-memories-none">{M.notHere}</p>
{:else}
	<h1 class="hx">{M.heading}</h1>
	{#if failed}
		<p class="say" role="alert">{M.failed} <button class="again" onclick={load}>{M.again}</button></p>
	{:else if groups?.length === 0}
		<p class="say" data-testid="tl-set-memories-empty">{M.none}</p>
	{:else if groups}
		<div class="mcd">
			{#each groups as group, i (group.app)}
				<button style:background={GROUNDS[i % GROUNDS.length]} data-testid="tl-set-memory-group" onclick={() => openAppPage(ALL_MEMORIES)}>
					<b>{nameOf(group.app)}</b>
					{#each group.titles as title, k (k)}<span>{title}</span>{/each}
					<em>{M.count(group.count)}</em>
				</button>
			{/each}
		</div>
	{/if}
	<div class="gap"></div>
	<SettingGroup>
		{#if $authStore.isAuthenticated}<SettingRow glyph="p" title={M.add} testId="tl-set-memory-new" onOpen={() => openAppPage('settings_memories/create')} />{/if}
		<SettingRow glyph="zbr" title={M.all} testId="tl-set-memory-all" onOpen={() => openAppPage(ALL_MEMORIES)} />
	</SettingGroup>
{/if}

<style>
	.mcd {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
	}
	.mcd button {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 3px;
		min-width: 0;
		min-height: 138px;
		padding: 14px 15px 15px;
		border-radius: 20px;
		color: #17191e;
		text-align: left;
	}
	.mcd b {
		margin-bottom: 5px;
		font-size: 17px;
		font-weight: 600;
	}
	.mcd span {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		font-size: 14.5px;
		line-height: 1.35;
		overflow-wrap: anywhere;
	}
	.mcd em {
		margin-top: auto;
		font-size: 14px;
		font-style: normal;
		opacity: 0.75;
	}
	.say {
		padding: 6px 2px;
		color: var(--mut);
	}
	.again {
		min-height: 44px;
		color: var(--bi);
		font-weight: 600;
	}
	.gap {
		height: 22px;
	}
</style>
