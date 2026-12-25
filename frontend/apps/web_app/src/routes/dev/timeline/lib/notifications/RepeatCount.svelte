<!-- RepeatCount: how often the same notice came, e.g. ×3 (the app's own wording for screen readers). -->
<script lang="ts">
	import { text } from '@repo/ui';

	let { count = 1 }: { count?: number } = $props();
</script>

{#if count > 1}
	<span
		class="rep"
		role="img"
		aria-label={$text('notifications.occurrence_count', { values: { count } })}
		data-testid="notification-repeat-count">×{count}</span
	>
{/if}

<style>
	.rep {
		flex: none;
		color: var(--mut);
		font-size: 13px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
</style>
