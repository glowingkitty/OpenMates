<!-- Header, footer and type of every page except the start page. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import '@repo/public-site/styles/publication-code.css';
  import SiteFooter from './SiteFooter.svelte';
  import SiteHeader from './SiteHeader.svelte';
  import type { SiteLanguage } from './copy';
  import './pages.css';

  interface Props {
    appBaseUrl: string; websiteBaseUrl: string; language: SiteLanguage; languageMode: 'manual' | 'account' | 'auto';
    languageUrls: Record<SiteLanguage, string>; automaticUrl?: string; news?: boolean; testid?: string; children: Snippet;
  }
  let { appBaseUrl, websiteBaseUrl, language, languageMode, languageUrls, automaticUrl, news = false, testid, children }: Props = $props();
</script>

<div class="om-page" data-testid={testid} data-locale={language}>
  <SiteHeader {appBaseUrl} {websiteBaseUrl} {language} {languageMode} {news} />
  {@render children()}
  <SiteFooter {appBaseUrl} {language} {languageMode} {languageUrls} {automaticUrl} />
</div>
