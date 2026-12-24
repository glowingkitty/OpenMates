<script lang="ts">
  import { icons, type IconName } from './icons';
  let { name, width = 2.1 }: { name: IconName; width?: number } = $props();
  const filled = $derived(name === 'github' || name === 'play');
</script>

<!-- Repository-owned path data from icons.ts. -->
<!-- eslint-disable-next-line svelte/no-at-html-tags -->
<svg viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke={name === 'github' ? 'none' : 'currentColor'} stroke-width={width} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html icons[name]}</svg>
