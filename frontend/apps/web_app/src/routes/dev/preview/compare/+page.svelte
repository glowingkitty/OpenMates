<!--
  /dev/preview/compare: open UI proposals waiting for (or holding) the owner's approval.
  Owner UI approval rule, 6 Dec 2026: docs/architecture/frontend/ui-approval.md.
-->
<script lang="ts">
	import type { UiProposal } from '@repo/ui/components/ui-proposals/types';
	import { proposalSlug } from './compareConfig';

	const manifests = import.meta.glob<{ default: UiProposal }>(
		'/../../packages/ui/src/components/ui-proposals/*/proposal.ts',
		{ eager: true }
	);
	const entries = Object.entries(manifests)
		.map(([key, module]) => ({ slug: proposalSlug(key), proposal: module.default }))
		.filter((entry): entry is { slug: string; proposal: UiProposal } => entry.slug !== null)
		.sort((a, b) => a.slug.localeCompare(b.slug));
</script>

<main data-testid="ui-compare-index">
	<h1>UI proposals</h1>
	{#if entries.length === 0}
		<p>No open UI proposals.</p>
	{:else}
		<ul>
			{#each entries as entry (entry.slug)}
				<li><a href="/dev/preview/compare/{entry.slug}">{entry.proposal.title}</a></li>
			{/each}
		</ul>
	{/if}
</main>

<style>
	main {
		padding: 24px;
		font-family: var(--font-primary, system-ui, sans-serif);
	}
</style>
