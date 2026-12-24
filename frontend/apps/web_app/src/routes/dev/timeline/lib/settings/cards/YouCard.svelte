<!-- YouCard: the person's picture; hidden in a restricted session, as the current app does. -->
<script lang="ts">
	import { isRestrictedSession } from '@openmates/ui/src/stores/pairSessionStore';
	import ProfilePicture from '../ProfilePicture.svelte';
	import SettingCard from '../SettingCard.svelte';
	import { A } from '../stringsAccount';
</script>

{#if !$isRestrictedSession}
	<SettingCard id="account" tint="#dde6fc" line={A.you.line}>
		{#snippet picture()}<span class="who"><ProfilePicture /></span>{/snippet}
	</SettingCard>
{/if}

<style>
	.who {
		--av-size: 62px;
		display: grid;
		place-items: center;
		width: 100%;
	}
</style>
