<!-- Header of every website page: wordmark, one News link and the orange button to the app. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { TESTFLIGHT_PUBLIC_URL, appleAppBetaEnabled, currentDeviceSignals, shouldOfferAppleBeta } from '@repo/public-site/appleBeta';
  import Icon from './Icon.svelte';
  import { siteCopy, type SiteLanguage } from './copy';

  interface Props { appBaseUrl: string; websiteBaseUrl: string; language: SiteLanguage; languageMode: 'manual' | 'account' | 'auto'; landing?: boolean; news?: boolean }
  let { appBaseUrl, websiteBaseUrl, language, languageMode, landing = false, news = false }: Props = $props();
  const copy = $derived(siteCopy[language]);
  // The app keeps its own Automatic mode; only an explicit choice travels along.
  const appUrl = $derived(`${appBaseUrl}/${languageMode === 'manual' ? `?lang=${language}` : ''}`);
  const newsUrl = $derived(language === 'de' ? '/de/news' : '/news');
  // Decided after mount: the server cannot know the device (marketing-landing.apple-app-beta).
  let offerApp = $state(false);
  onMount(() => { offerApp = appleAppBetaEnabled(location.search) && shouldOfferAppleBeta(currentDeviceSignals()); });
</script>

<header data-testid="public-site-header" data-language-mode={languageMode}>
  <div class="in" class:offer={offerApp}>
    <a class="logo wordmark" href={`${websiteBaseUrl}/?lang=${language}`} aria-label={copy.home}><i>Open</i>Mates</a>
    {#if landing}
      <a class="h" href="#day">{copy.how}</a>
      <a class="h" href="#private">{copy.privacy}</a>
    {/if}
    <a class="h news" href={newsUrl} aria-current={news ? 'page' : undefined} data-testid="site-news-link">{copy.news}</a>
    {#if !landing}
      <span style="flex:1"></span>
      <a class="ib" href="https://github.com/glowingkitty/OpenMates" target="_blank" rel="noopener noreferrer" aria-label="OpenMates on GitHub"><Icon name="github" /></a>
    {/if}
    {#if offerApp}
      <a class="h web" href={appUrl} data-testid="landing-open-web-app">{copy.openWebApp}</a>
      <a class="go sm" data-main-button href={TESTFLIGHT_PUBLIC_URL} target="_blank" rel="noopener noreferrer" data-testid="landing-get-the-app"><Icon name="dl" />{copy.getApp}</a>
    {:else}
      <a class="go sm" data-main-button href={appUrl} data-testid="landing-open-web-app"><Icon name="leave" />{copy.open}</a>
    {/if}
  </div>
</header>
