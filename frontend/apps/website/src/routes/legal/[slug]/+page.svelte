<script lang="ts">
  import Icon from '$lib/design/Icon.svelte';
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
    <!-- The server renders the legal Markdown with raw HTML disabled and cuts it into its parts. -->
    <article>
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      <div class="legal-intro">{@html data.intro}</div>
      <nav class="legal-contents" aria-label={data.locale === 'de' ? 'Inhalt' : 'Contents'} data-testid="legal-contents">
        {#each data.parts as part (part.id)}<a href={`#${part.id}`}><span class="hic"><Icon name={part.icon} /></span><span>{part.title}</span></a>{/each}
      </nav>
      {#each data.parts as part (part.id)}
        <section id={part.id} data-testid="legal-part">
          <span class="hic"><Icon name={part.icon} /></span>
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html part.html}
        </section>
      {/each}
    </article>
  </main>
</SitePage>
