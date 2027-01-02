<script lang="ts">
  import ConfirmNewsletter from '$lib/design/ConfirmNewsletter.svelte';
  import SitePage from '$lib/design/SitePage.svelte';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();
</script>
<svelte:head><title>{data.language === 'de' ? 'Newsletter bestätigen' : 'Confirm newsletter'} — OpenMates</title><meta name="robots" content="noindex, nofollow" /></svelte:head>
<SitePage appBaseUrl={data.appBaseUrl} websiteBaseUrl={data.websiteBaseUrl} language={data.language} languageMode={data.languageMode} languageUrls={{ en: '?lang=en', de: '?lang=de' }} automaticUrl="?">
  <ConfirmNewsletter apiBaseUrl={data.apiBaseUrl} signalUrl={data.signalUrl} token={data.token} language={data.language} />
</SitePage>
