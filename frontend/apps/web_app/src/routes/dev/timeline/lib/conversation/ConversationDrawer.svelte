<!--
  ConversationDrawer (entry): always mounted by the shell, no props. Listens to the one
  conversation from the start, so a chat it has just started becomes the large card under
  Now also with the drawer closed, and shows the panel while `nav.drawer`.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
		import { nav } from '../core/nav.svelte';
	import { startConversation } from './api.svelte';
	import { closeCall } from './callLink';
	import DrawerPanel from './DrawerPanel.svelte';

	startConversation();
	// Unmounted when the timeline is left or signed out: a call's core session ends with it.
	onDestroy(closeCall);
</script>

{#if nav.drawer}<DrawerPanel />{/if}
