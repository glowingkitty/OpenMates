<!--
  HomeFooter: the quiet links at the end of Settings (drawing `.ft3`). A self-hosted server has no
  legal pages of ours, as in the current app.
-->
<script lang="ts">
	import { locale } from 'svelte-i18n';
	import { externalLinks, getPublicLegalUrl } from '@openmates/ui/src/config/links';
	import { S } from './strings';

	let { selfHosted }: { selfHosted: boolean } = $props();

	const F = S.footer;
	const legal = (slug: string): string => getPublicLegalUrl(`/legal/${slug}?lang=${encodeURIComponent($locale || 'en')}`);
	const columns = $derived([
		{ title: F.meet, links: [['Luma', externalLinks.luma], ['Meetup', externalLinks.meetup], ['Eventbrite', externalLinks.eventbrite]] },
		{ title: F.follow, links: [['Mastodon', externalLinks.mastodon], ['Bluesky', externalLinks.bluesky], ['Instagram', externalLinks.instagram], ['Discord', externalLinks.discord]] },
		...(selfHosted ? [] : [{ title: F.legal, links: [[F.imprint, legal('imprint')], [F.privacy, legal('privacy')], [F.terms, legal('terms')]] }])
	]);
</script>

<footer class="ft3" data-testid="tl-set-footer">
	{#each columns as { title, links } (title)}
		<div>
			<b>{title}</b>
			{#each links as [name, href] (href)}<a {href} target="_blank" rel="noopener noreferrer" data-testid="tl-set-link">{name}</a>{/each}
		</div>
	{/each}
</footer>

<style>
	.ft3 {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 12px;
		margin: 28px 2px 8px;
		color: var(--mut);
		font-size: 14px;
	}
	b {
		display: block;
		margin-bottom: 5px;
		color: var(--ink);
		font-weight: 600;
	}
	a {
		display: flex;
		align-items: center;
		min-height: 32px;
		color: inherit;
		text-decoration: none;
	}
</style>
