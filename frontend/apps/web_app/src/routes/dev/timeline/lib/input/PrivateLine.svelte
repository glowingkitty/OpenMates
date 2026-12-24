<!--
  PrivateLine: one quiet line under the words of the text field that says how many private details
  the AI will not see (version 13 additions, 2.2). Nothing found: no line.
-->
<script lang="ts">
	import { marked } from './privateDetails.svelte';
	import { S } from './strings';
</script>

{#if marked.count > 0}
	<div class="private-line" role="status" data-testid="tl-private-line">
		<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
			><path d="M12 3l7.5 3v5.5c0 4.500-3 8-7.500 9.500-4.500-1.500-7.500-5-7.500-9.500V6z" /></svg
		>
		<span>{S.private.hidden(marked.count)}</span>
	</div>
{/if}

<style>
	/* Values as drawn in the version 13 additions; the shield is lighter on dark. */
	.private-line {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 8px 0 10px;
		font-size: 14.5px;
		font-weight: 500;
		color: var(--mut);
	}
	svg {
		flex: none;
		color: light-dark(#7a5a00, #ffd76a);
	}
</style>
