<!--
  CardPic: the picture of a timeline card. A real resolved picture when the card has one,
  else the project icon (or the chat glyph) on a plain field, with the title when asked
  (contract: "newest result, or the project icon and the title; nothing is made up").
-->
<script lang="ts">
	import type { TimelineCard } from '../core/types';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { chatLook } from '../data/cards.svelte';

	let { card, withTitle = false }: { card: TimelineCard; withTitle?: boolean } = $props();
	const url = $derived(card.picture?.url);
	/** Project icon, else the icon the chat itself has. */
	const look = $derived(card.project ?? chatLook(card.id));
</script>

{#if url}
	<span class="pic" style:background-image="url({url})"></span>
{:else}
	<span class="pic none">
		{#if look}
			<ProjectIcon icon={look.icon} category={look.category} />
		{:else}
			<span class="gl"><Glyph name="ch" size={30} /></span>
		{/if}
		{#if withTitle}<b>{card.title}</b>{/if}
	</span>
{/if}
