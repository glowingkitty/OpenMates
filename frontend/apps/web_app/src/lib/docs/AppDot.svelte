<!-- AppDot: an app as a round icon, its white symbol on its own colours (same as the timeline's AppDot). -->
<script lang="ts">
	import Icon from './Icon.svelte';

	let { app, icon, size = 46 }: { app: string; icon: string; size?: number } = $props();
</script>

<span style:--s="{size}px" style:background="var(--color-app-{app})"><Icon name={icon} size={size * 0.5} /></span>

<style>
	span {
		display: grid;
		place-items: center;
		flex: none;
		width: var(--s);
		height: var(--s);
		border-radius: 50%;
		color: #fff;
		line-height: 0;
	}
</style>
