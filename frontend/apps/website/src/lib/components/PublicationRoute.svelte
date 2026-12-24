<script lang="ts">
	import Article from '$lib/design/Article.svelte';
	import NewsList from '$lib/design/NewsList.svelte';
	import SitePage from '$lib/design/SitePage.svelte';
	import type { ArticleView, Entry, ListFilter } from '$lib/design/types';
	import type { PublicPublicationPageData } from '@repo/public-site/publications/types';

	interface Props {
		data: Omit<PublicPublicationPageData, 'surface' | 'linksById'> & {
			appBaseUrl: string; apiBaseUrl: string; languageMode: 'manual' | 'account' | 'auto';
			article: ArticleView | null; entries: Entry[]; filter: ListFilter;
		};
	}

	let { data }: Props = $props();
	const languageUrls = $derived(data.locale === 'de' ? { de: data.canonicalUrl, en: data.alternateUrl } : { en: data.canonicalUrl, de: data.alternateUrl });
</script>

<svelte:head>
	<title>{data.pageTitle} — OpenMates</title>
	<meta name="description" content={data.pageDescription} />
	<meta name="robots" content={data.isDevHost ? 'noindex, nofollow' : 'index, follow'} />
	<link rel="canonical" href={data.canonicalUrl} />
	<link rel="alternate" hreflang={data.locale} href={data.canonicalUrl} />
	<link rel="alternate" hreflang={data.alternateLocale} href={data.alternateUrl} />
	<link rel="alternate" hreflang="x-default" href={data.locale === 'en' ? data.canonicalUrl : data.alternateUrl} />

	<meta property="og:type" content={data.selectedSlug ? 'article' : 'website'} />
	<meta property="og:url" content={data.canonicalUrl} />
	<meta property="og:title" content={`${data.pageTitle} — OpenMates`} />
	<meta property="og:description" content={data.pageDescription} />
	<meta property="og:site_name" content="OpenMates" />
	<meta property="og:locale" content={data.locale === 'de' ? 'de_DE' : 'en_US'} />
	{#if data.ogImage}<meta property="og:image" content={data.ogImage} />{/if}

	<meta name="twitter:card" content={data.ogImage ? 'summary_large_image' : 'summary'} />
	<meta name="twitter:title" content={`${data.pageTitle} — OpenMates`} />
	<meta name="twitter:description" content={data.pageDescription} />
	{#if data.ogImage}<meta name="twitter:image" content={data.ogImage} />{/if}

	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html `<script type="application/ld+json">${data.jsonLd}<` + `/script>`}
</svelte:head>

<SitePage appBaseUrl={data.appBaseUrl} websiteBaseUrl={new URL(data.canonicalUrl).origin} language={data.locale} languageMode={data.languageMode} {languageUrls} news testid="newsroom-surface">
	{#if data.article}
		{#key data.canonicalUrl}<Article article={data.article} language={data.locale} />{/key}
	{:else}
		<NewsList entries={data.entries} filter={data.filter} language={data.locale} apiBaseUrl={data.apiBaseUrl} />
	{/if}
</SitePage>
