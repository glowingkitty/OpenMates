<!--
  ShareIcon: an icon of the share sheet. The app's own icon files, in the colour of the words
  around them, and the two shapes for a flat and a tall picture.
-->
<script lang="ts">
	export type ShareIconName =
		| 'embed' | 'chat' | 'share' | 'copy' | 'download' | 'time' | 'password' | 'anonym' | 'settings' | 'check' | 'flat' | 'tall';

	let { name, size = 22 }: { name: ShareIconName; size?: number } = $props();
</script>

{#if name === 'flat' || name === 'tall'}
	<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
		{#if name === 'flat'}
			<rect x="2.5" y="5.5" width="19" height="13" rx="3.5" />
			<path d="M6.5 14.5h7" />
		{:else}
			<rect x="5" y="2" width="14" height="20" rx="3.5" />
			<path d="M9 7.5h6M9 12h6M9 16.5h3.5" />
		{/if}
	</svg>
{:else}
	<i style:width="{size}px" style:height="{size}px" style:--i="var(--icon-url-{name})" aria-hidden="true"></i>
{/if}

<style>
	svg,
	i {
		flex: none;
		display: block;
	}
	i {
		background: currentColor;
		-webkit-mask: var(--i) center / contain no-repeat;
		mask: var(--i) center / contain no-repeat;
	}
</style>
