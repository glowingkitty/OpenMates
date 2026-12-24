<!--
  SettingGroup: rows that belong together on one card (drawing `Srow`, class `.srs`), with an
  optional heading and its icon above them.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Glyph from '../core/Glyph.svelte';

	let { heading, glyph, children }: { heading?: string; glyph?: string; children: Snippet } = $props();
</script>

{#if heading}
	<h2>{#if glyph}<i class="ci"><Glyph name={glyph} size={18} /></i>{/if}{heading}</h2>
{/if}
<div class="srs">{@render children()}</div>
