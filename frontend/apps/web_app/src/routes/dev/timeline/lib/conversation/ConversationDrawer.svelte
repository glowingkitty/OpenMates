<!--
  ConversationDrawer (entry): always mounted by the shell, no props. Listens to the one
  conversation from the start, so a chat it has just started becomes the large card under
  Now also with the drawer closed, and shows the panel while `nav.drawer`. A result in an answer
  opens in the same full view as in a card's chat; with a card open, the card shows that view itself.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import EmbedOverlay from '../card/EmbedOverlay.svelte';
	import { glide, nav } from '../core/nav.svelte';
	import { conversation, startConversation } from './api.svelte';
	import { closeCall } from './callLink';
	import DrawerPanel from './DrawerPanel.svelte';
	import { S } from './strings';

	let result = $state<EmbedOverlay>();

	startConversation();
	// Unmounted when the timeline is left or signed out: a call's core session ends with it.
	onDestroy(closeCall);

	/** One press goes one step back: out of the opened result first, then the drawer closes. */
	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || e.defaultPrevented || !nav.drawer || nav.open || nav.typing) return;
		if (!result?.close()) glide(() => (nav.drawer = false));
		e.preventDefault();
	}
</script>

<svelte:window onkeydown={onKey} />

{#if nav.drawer}
	<DrawerPanel />
	{#if nav.open?.kind !== 'card'}<EmbedOverlay bind:this={result} title={S.region} icon={null} chatId={conversation.chatId} />{/if}
{/if}
