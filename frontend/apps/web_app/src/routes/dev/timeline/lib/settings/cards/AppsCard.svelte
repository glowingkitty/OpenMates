<!-- AppsCard: the first six apps this account can use, and how many there are. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { discoverableApps, featureAvailabilityStore, initializeFeatureAvailability, initializeUserAvailableSkills, userAvailableSkillsStore } from '@openmates/ui/src/stores/appSkillsStore';
	import AppIcon from '../AppIcon.svelte';
	import SettingCard from '../SettingCard.svelte';
	import { A } from '../stringsAccount';

	/** AI has its own page, as in the current app. */
	const apps = $derived(Object.values($discoverableApps).filter((app) => app.id !== 'ai'));

	/** Before it is known which apps are switched on here, the list still holds the others: no number yet. */
	const known = $derived($featureAvailabilityStore.initialized && $userAvailableSkillsStore.initialized);

	onMount(() => {
		void initializeFeatureAvailability();
		void initializeUserAvailableSkills();
	});
</script>

<SettingCard id="apps" tint="#e3e8f4" line={known && apps.length ? A.apps.count(apps.length) : undefined}>
	{#snippet picture()}
		<span class="six">{#each apps.slice(0, 6) as app (app.id)}<AppIcon {app} size={38} />{/each}</span>
	{/snippet}
</SettingCard>

<style>
	.six {
		display: grid;
		grid-template-columns: repeat(3, 38px);
		gap: 10px;
		place-content: center;
		width: 100%;
	}
</style>
