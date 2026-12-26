<!-- Bubble: a message as the timeline shows it: mine with its tip at the right, an answer at the left. -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { mine = false, ground, children }: { mine?: boolean; ground?: string; children: Snippet } = $props();
</script>

<div class="bubble" class:mine style:--ground={ground} data-testid="docs-bubble">{@render children()}</div>

<style>
	.bubble {
		position: relative;
		width: fit-content;
		max-width: 100%;
		padding: 11px 15px;
		border-radius: 18px;
		background: var(--ground, var(--card));
		color: var(--ink);
		font-size: 15.5px;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}
	.mine {
		background: var(--ground, var(--me));
	}
	.bubble::before {
		content: '';
		position: absolute;
		bottom: 0;
		left: -7px;
		width: 22px;
		height: 18px;
		background: inherit;
		mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 22'%3E%3Cpath d='M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z'/%3E%3C/svg%3E") center / 100% 100% no-repeat;
		transform: scaleX(-1);
	}
	.mine::before {
		right: -7px;
		left: auto;
		transform: none;
	}
</style>
