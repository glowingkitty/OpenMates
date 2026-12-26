<!--
  SharedResult: one result opened by its shared link, in the common full view, without a chat
  around it. Closing it leaves the timeline.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import EmbedOverlay from '../card/EmbedOverlay.svelte';
	import { nav } from '../core/nav.svelte';
	import { sharedLink } from './sharedLink.svelte';

	let { result }: { result: { embedId: string; type: string } } = $props();
	let overlay = $state<EmbedOverlay>();

	onMount(() => {
		void overlay?.open({ embedId: result.embedId, embedType: result.type });
	});

	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || nav.drawer || nav.typing || e.defaultPrevented) return;
		if (overlay?.close()) e.preventDefault();
	}
</script>

<svelte:window onkeydown={onKey} />
<EmbedOverlay bind:this={overlay} title="" icon={null} listening={false} onClosed={() => (sharedLink.result = null)} />
