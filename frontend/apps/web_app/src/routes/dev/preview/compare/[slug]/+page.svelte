<!--
  /dev/preview/compare/<slug>: before/after review page of a UI proposal
  (packages/ui/src/components/ui-proposals/<slug>/proposal.ts), or
  /dev/preview/compare/adhoc?before=<path>&after=<path> without a manifest.
  Query: theme=light|dark, width=<px>. Owner UI approval rule, 6 Dec 2026.
-->
<script lang="ts">
	import { page } from '$app/state';
	import type { UiProposal } from '@repo/ui/components/ui-proposals/types';
	import CompareView from '../CompareView.svelte';
	import { ADHOC_SLUG, DEFAULT_WIDTH, adhocProposal, parseTheme, parseWidth, proposalSlug } from '../compareConfig';

	const manifests = import.meta.glob<{ default: UiProposal }>(
		'/../../packages/ui/src/components/ui-proposals/*/proposal.ts',
		{ eager: true }
	);
	const proposals = new Map<string, UiProposal>();
	for (const [key, module] of Object.entries(manifests)) {
		const slug = proposalSlug(key);
		if (slug) proposals.set(slug, module.default);
	}

	let resolved = $derived.by((): { proposal: UiProposal | null; error: string | null } => {
		const slug = page.params.slug ?? '';
		if (slug === ADHOC_SLUG) {
			try {
				return { proposal: adhocProposal(page.url.searchParams), error: null };
			} catch (error) {
				return { proposal: null, error: error instanceof Error ? error.message : String(error) };
			}
		}
		const proposal = proposals.get(slug);
		return proposal ? { proposal, error: null } : { proposal: null, error: `No UI proposal named ${slug}` };
	});
	let theme = $derived(parseTheme(page.url.searchParams.get('theme')));
	let width = $derived(
		parseWidth(page.url.searchParams.get('width'), resolved.proposal?.width ?? DEFAULT_WIDTH)
	);
</script>

{#if resolved.proposal}
	<CompareView proposal={resolved.proposal} {theme} {width} />
{:else}
	<p data-testid="ui-compare-error">{resolved.error}</p>
{/if}
