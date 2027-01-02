<!--
  AppDot: the round icon of an app (prototype `.apc`): its white symbol on its own colours, both
  from the variables the current app defines for every app.
-->
<script lang="ts">
	import { appSkillsStore } from '@openmates/ui/src/stores/appSkillsStore';

	let { app, size = 30 }: { app: string; size?: number } = $props();

	const symbol = $derived((appSkillsStore.getApp(app)?.icon_image ?? app).replace(/\.svg$/, ''));
</script>

<i style:--s="{size}px" style:--c="var(--color-app-{app})" style:--i="var(--icon-url-{symbol})" aria-hidden="true"></i>

<style>
	i {
		display: grid;
		place-items: center;
		flex: none;
		width: var(--s);
		height: var(--s);
		border-radius: 50%;
		background: var(--c);
	}
	i::before {
		content: '';
		width: 50%;
		height: 50%;
		background: var(--on-pic);
		-webkit-mask: var(--i) center / contain no-repeat;
		mask: var(--i) center / contain no-repeat;
	}
</style>
