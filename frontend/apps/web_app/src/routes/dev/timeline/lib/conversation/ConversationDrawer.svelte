<!--
  ConversationDrawer (entry): always mounted by the shell, no props. Listens to the one
  conversation from the start, so a chat it has just started becomes the large card under
  Now also with the drawer closed, and shows the panel while `nav.drawer`. A result in an answer
  opens in the same full view as in a card's chat, above the drawer; an open card below leaves it to the drawer.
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
	let bottom = $state(150);

	startConversation();
	// Unmounted when the timeline is left or signed out: a call's core session ends with it.
	onDestroy(closeCall);

	/** One press goes one step back: out of the opened result first, then the drawer closes. */
	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || e.defaultPrevented || !nav.drawer || nav.typing) return;
		if (!result?.close()) glide(() => (nav.drawer = false));
		e.preventDefault();
	}
</script>

<svelte:window onkeydown={onKey} />

{#if nav.drawer}
	<DrawerPanel bind:bottom />
	<!-- Ends where the bar begins, as over a card, so its own buttons stay free. -->
	<div class="room" data-result-room style:--bar="{bottom}px">
		<EmbedOverlay bind:this={result} title={S.region} icon={null} chatId={conversation.chatId} />
	</div>
{/if}

<style>
	.room {
		position: fixed;
		inset: 0 0 var(--bar);
		z-index: 21;
		pointer-events: none;
	}
	.room > :global(*) {
		pointer-events: auto;
	}
	/* The bar stands on the page and not on the drawer's veil while a result is open. */
	.room:has(> :global([data-full-frame]))::after {
		content: '';
		position: fixed;
		inset: auto 0 0;
		height: var(--bar);
		background: var(--bg);
	}
	/* On a phone the bar has the drawer's colour; over a result it has the page's. */
	:global(.tl-root:has([data-result-room] > [data-full-frame]) .foot > .bar.under) {
		background: var(--bg);
	}
</style>
