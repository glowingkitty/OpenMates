<!-- LookCard: a small page in the chosen look, or in both when it follows the device. -->
<script lang="ts">
	import { themeMode } from '@openmates/ui/src/stores/theme';
	import MiniPage from '../MiniPage.svelte';
	import SettingCard from '../SettingCard.svelte';
	import { S } from '../strings';
</script>

<SettingCard id="interface" line={S.cards.look[$themeMode]}>
	{#snippet picture()}
		{#if $themeMode !== 'dark'}<MiniPage />{/if}
		{#if $themeMode !== 'light'}<MiniPage dark />{/if}
	{/snippet}
</SettingCard>
