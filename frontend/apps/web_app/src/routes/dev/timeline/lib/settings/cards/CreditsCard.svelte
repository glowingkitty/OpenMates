<!-- CreditsCard: what is left and the use of the last seven days; without that answer only the number. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import SettingCard from '../SettingCard.svelte';
	import { C } from '../stringsCredits';
	import { heightOf, loadWeek, type UsedDay } from '../weekUsage';

	let week = $state.raw<UsedDay[]>([]);
	const credits = $derived($userProfile.credits ?? 0);

	onMount(() => {
		loadWeek().then(
			(days) => (week = days),
			(error) => console.error('[timeline/settings] The bars of the Credits card could not be loaded:', error)
		);
	});
</script>

<SettingCard id="billing" tint="#fdebd3" line={C.card(credits)}>
	{#snippet picture()}
		<b>{credits.toLocaleString('en')}</b>
		<span class="bars">{#each week as day (day.date)}<i style:height="{heightOf(day, week)}%"></i>{/each}</span>
	{/snippet}
</SettingCard>

<style>
	b {
		color: #17191e;
		font-size: 27px;
		letter-spacing: -0.02em;
		line-height: 1.1;
	}
	.bars {
		position: absolute;
		right: 16px;
		bottom: 0;
		left: 16px;
		display: flex;
		align-items: flex-end;
		gap: 6px;
		height: 46%;
	}
	i {
		flex: 1;
		border-radius: 5px 5px 0 0;
		background: #e8963a;
	}
</style>
