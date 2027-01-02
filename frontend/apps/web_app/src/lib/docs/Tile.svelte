<!-- Tile: a page as a card of the overview: its picture on its tint, its name below. -->
<script lang="ts">
	import Art from './Art.svelte';
	import type { Tint } from './types';

	let { id, href, title, tint }: { id: string; href: string; title: string; tint: Tint } = $props();
</script>

<a {href} data-testid="docs-tile" data-page={id}>
	<span class="ground" style:background="var(--{tint})"><Art {id} /></span>
	<span class="name">{title}</span>
</a>

<style>
	a {
		display: grid;
		align-content: start;
		gap: 9px;
		border-radius: 20px;
		color: var(--ink) !important;
	}
	.ground {
		display: grid;
		place-items: center;
		height: 116px;
		overflow: hidden;
		border-radius: 20px;
	}
	.name {
		padding-left: 3px;
		font-weight: 600;
		font-size: 16px;
		line-height: 1.35;
	}
	a:hover .name {
		text-decoration: underline;
	}
</style>
