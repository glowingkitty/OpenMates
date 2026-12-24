<!-- PrivacyCard: a letter with the hidden words covered; uncovered while hiding is switched off. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { personalDataStore } from '@openmates/ui/src/stores/personalDataStore';
	import HidingExample from '../HidingExample.svelte';
	import SettingCard from '../SettingCard.svelte';
	import { P } from '../stringsPrivacy';

	const { settings, enhancementReady } = personalDataStore;
	const on = $derived($settings.masterEnabled);
	onMount(() => void personalDataStore.loadFromStorage());
</script>

<SettingCard id="privacy" tint="#dcefe6" line={$enhancementReady ? (on ? P.hidden : P.shown) : undefined}>
	{#snippet picture()}<span class="letter"><HidingExample as={on ? 'bar' : 'words'} /></span>{/snippet}
</SettingCard>

<style>
	.letter {
		position: absolute;
		inset: 17px 17px 0;
		padding: 13px 14px;
		overflow: hidden;
		border-radius: 12px 12px 0 0;
		background: white;
		color: #17191e;
		font-size: 13.5px;
		line-height: 1.65;
	}
</style>
