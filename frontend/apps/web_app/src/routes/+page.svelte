<!--
  The main address: the timeline. The previous page is no longer part of the code; a test build that
  needs it takes routes/+page.svelte from the commit before this one. The head tags are those of the
  prerendered page.
-->
<script lang="ts">
	import { text, LANGUAGE_CODES } from '@repo/ui';
	import TimelinePage from './dev/timeline/lib/shell/TimelinePage.svelte';

</script>

<svelte:head>
	<title>{$text('metadata.webapp.title')}</title>
	<meta name="description" content={$text('metadata.webapp.description')} />
	<meta name="keywords" content={$text('metadata.default.keywords')} />
	{#each LANGUAGE_CODES as lang}
		<link rel="alternate" hreflang={lang} href="https://openmates.org/?lang={lang}" />
	{/each}
	<link rel="alternate" hreflang="x-default" href="https://openmates.org/" />
	<meta property="og:title" content={$text('metadata.webapp.title')} />
	<meta property="og:description" content={$text('metadata.webapp.description')} />
	<meta property="og:type" content="website" />
	<meta property="og:url" content="https://openmates.org" />
	<meta property="og:image" content="https://openmates.org/images/og-image.jpg" />
	<meta property="og:site_name" content="OpenMates" />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={$text('metadata.webapp.title')} />
	<meta name="twitter:description" content={$text('metadata.webapp.description')} />
	<meta name="twitter:image" content="https://openmates.org/images/og-image.jpg" />
	<link rel="canonical" href="https://openmates.org" />
</svelte:head>

<TimelinePage />
