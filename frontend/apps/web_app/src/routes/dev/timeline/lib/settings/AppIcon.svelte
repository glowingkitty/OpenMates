<!-- AppIcon: an app's own icon on its own colour, in the rounded form of the timeline's icons. -->
<script lang="ts">
	import Icon from '@openmates/ui/src/components/Icon.svelte';
	import type { AppMetadata } from '@openmates/ui/src/types/apps';

	let { app, size = 62 }: { app: AppMetadata; size?: number } = $props();

	/** Three icon files are named differently from the icon (as in the current app's AppStoreCard). */
	const RENAMED: Record<string, string> = { email: 'mail', coding: 'code', heart: 'health' };
	const file = $derived((app.icon_image ?? '').replace(/\.svg$/, '').trim());
</script>

<span class="ai" aria-hidden="true" style:--s="{size}px" style:background="var(--color-app-{app.id})">
	<Icon name={RENAMED[file] ?? (file || 'app')} type="app" size="{Math.round(size * 0.62)}px" borderColor={null} noMargin noAnimation ariaHidden />
</span>

<style>
	.ai {
		display: grid;
		place-items: center;
		width: var(--s);
		height: var(--s);
		border-radius: calc(var(--s) * 0.31);
		overflow: hidden;
	}
</style>
