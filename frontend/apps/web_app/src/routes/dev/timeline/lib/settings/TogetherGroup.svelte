<!--
  TogetherGroup: teams, projects, mates and shared chats on the start page of Settings (drawing
  `more()`). A row the server has switched off, or that a restricted session may not open, is not
  shown, as in the current app.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { featureAvailabilityStore, initializeFeatureAvailability } from '@openmates/ui/src/stores/appSkillsStore';
	import { isRestrictedSession } from '@openmates/ui/src/stores/pairSessionStore';
	import { go } from '../core/nav.svelte';
	import SettingGroup from './SettingGroup.svelte';
	import SettingRow from './SettingRow.svelte';
	import { openAppPage } from './appPage';
	import { A } from './stringsAccount';

	const T = A.together;
	const off = $derived($featureAvailabilityStore.disabledById);
	const has = (feature: string): boolean => off !== null && off[feature] !== true;

	onMount(() => void initializeFeatureAvailability());
</script>

<SettingGroup heading={T.title} glyph="te">
	{#if has('platform:teams') && !$isRestrictedSession}
		<SettingRow glyph="te" title={T.teams} testId="tl-set-teams" onOpen={() => openAppPage('teams')} />
	{/if}
	{#if has('platform:projects')}
		<SettingRow glyph="al" title={T.projects} testId="tl-set-projects" onOpen={() => go({ view: 'projects', open: null })} />
	{/if}
	<SettingRow glyph="sp" title={T.mates} testId="tl-set-mates" onOpen={() => openAppPage('mates')} />
	<SettingRow glyph="lk" title={T.shared} testId="tl-set-shared" onOpen={() => openAppPage('shared')} />
</SettingGroup>
