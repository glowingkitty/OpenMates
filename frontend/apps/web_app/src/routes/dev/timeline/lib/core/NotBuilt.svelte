<!--
  NotBuilt: the visible marker for a part of the timeline interface that is not finished.
  Owner rule: a part that is not built is left out visibly, never faked with invented data.
-->
<script lang="ts">
	let { what }: { what: string } = $props();
</script>

<div class="nb" data-testid="tl-not-built" data-what={what}>
	<strong>{what}</strong>
	<span>Not built yet</span>
</div>

<style>
	.nb {
		margin: 16px;
		padding: 18px;
		border-radius: 18px;
		border: 2px dashed var(--line);
		color: var(--mut);
		display: grid;
		gap: 4px;
		font-size: 14px;
	}
	.nb strong {
		color: var(--ink);
		font-weight: 600;
	}
</style>
