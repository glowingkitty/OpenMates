<!-- AppHero: the picture of an app: its white symbol on its own colours. -->
<script lang="ts">
	import Icon from './Icon.svelte';

	let { app, icon }: { app: string; icon: string } = $props();
</script>

<div style:background="var(--color-app-{app})" data-testid="docs-picture"><Icon name={icon} size={82} /></div>

<style>
	div {
		display: grid;
		place-items: center;
		height: 190px;
		border-radius: 26px;
		color: #fff;
	}
</style>
