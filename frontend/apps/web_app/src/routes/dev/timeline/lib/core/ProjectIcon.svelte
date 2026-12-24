<!--
  ProjectIcon: the rounded project icon of the timeline interface (prototype `ic(p)`, class `.ic`).
  Real data only: the project's own icon name and category, drawn with the existing category
  gradient and Lucide icon helpers of the current app (same look source as the Projects page).
  Size comes from the parent through `--pi-size` / `--pi-radius` (default 24 px, radius 7 px).
-->
<script lang="ts">
	import {
		getCategoryGradientColors,
		getLucideIcon,
		getValidIconName
	} from '@openmates/ui/src/utils/categoryUtils';

	let { icon, category }: { icon?: string | null; category?: string | null } = $props();

	const cat = $derived(category || 'productivity');
	const colors = $derived(getCategoryGradientColors(cat));
	const Icon = $derived(
		getLucideIcon(getValidIconName(icon && icon !== 'folder' ? icon : 'folder', cat))
	);
	const bg = $derived(
		colors
			? `linear-gradient(135deg, ${colors.start}, ${colors.end})`
			: 'linear-gradient(135deg, var(--main-a), var(--main-b))'
	);
</script>

<span class="ic" style:background={bg} aria-hidden="true">
	<Icon size="58%" strokeWidth={2.2} color="currentColor" />
</span>

<style>
	.ic {
		width: var(--pi-size, 24px);
		height: var(--pi-size, 24px);
		border-radius: var(--pi-radius, 7px);
		flex: none;
		color: white;
		display: grid;
		place-items: center;
		overflow: hidden;
	}
	.ic :global(svg) {
		width: 58%;
		height: 58%;
	}
</style>
