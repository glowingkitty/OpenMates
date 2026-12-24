<script lang="ts">
  import SitePage from '$lib/design/SitePage.svelte';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();
  const path = $derived(`/legal/${data.slug}`);
</script>
<svelte:head>
  <title>{data.title} — OpenMates</title>
  <meta name="description" content={data.description} />
  <meta name="robots" content={data.isDevHost ? 'noindex, nofollow' : 'index, follow'} />
  <link rel="canonical" href={data.canonicalUrl} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content={`${data.title} — OpenMates`} />
  <meta property="og:description" content={data.description} />
  <meta property="og:image" content="https://openmates.org/images/og-image.jpg" />
  <!-- JSON-LD is serialized from repository-owned legal metadata and a validated origin. -->
  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
  {@html `<script type="application/ld+json">${data.jsonLd}<` + `/script>`}
</svelte:head>
<SitePage appBaseUrl={data.appBaseUrl} websiteBaseUrl={data.websiteBaseUrl} language={data.locale} languageMode={data.languageMode} languageUrls={{ en: `${path}?lang=en`, de: `${path}?lang=de` }} automaticUrl={path}>
  <main class="legal-document art in">
    <article>
      <!-- The server renders canonical legal Markdown with raw HTML disabled. -->
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      {@html data.bodyHtml}
    </article>
  </main>
</SitePage>
