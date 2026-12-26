<!-- Icon: a symbol of the app (packages/ui/static/icons) in the colour of the words around it. -->
<script lang="ts">
	let { name, size = 24 }: { name: string; size?: number } = $props();
</script>

<i style:--s="{size}px" style:--i="var(--icon-url-{name})" aria-hidden="true" data-icon={name}></i>

<style>
	i {
		display: inline-block;
		flex: none;
		width: var(--s);
		height: var(--s);
		background: currentColor;
		-webkit-mask: var(--i) center / contain no-repeat;
		mask: var(--i) center / contain no-repeat;
	}
</style>
