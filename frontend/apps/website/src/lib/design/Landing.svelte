<!-- Start page: one day with OpenMates, from the approved drawing. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { TESTFLIGHT_PUBLIC_URL, appleAppBetaEnabled } from '@repo/public-site/appleBeta';
  import { landingCopy } from '@repo/public-site/components/landing/landingLocale';
  import type { LandingPublication } from '@repo/public-site/components/landing/landingPageContent';
  import DayRail from './DayRail.svelte';
  import Icon from './Icon.svelte';
  import Moment from './Moment.svelte';
  import Prices from './Prices.svelte';
  import SiteFooter from './SiteFooter.svelte';
  import SiteHeader from './SiteHeader.svelte';
  import { siteCopy, type SiteLanguage } from './copy';
  import { film } from './film';
  import './landing.css';

  interface Props { appBaseUrl: string; websiteBaseUrl: string; language: SiteLanguage; languageMode: 'manual' | 'account' | 'auto'; events: LandingPublication[] }
  let { appBaseUrl, websiteBaseUrl, language, languageMode, events }: Props = $props();
  const copy = $derived(siteCopy[language]);
  const beta = $derived(landingCopy[language]);
  const appUrl = $derived(`${appBaseUrl}/${languageMode === 'manual' ? `?lang=${language}` : ''}`);
  const gallery = ['bakery', 'lease', 'moon', 'words', 'slide', 'chart', 'pasta', 'logos'] as const;
  // One switch in appleBeta.ts; read after mount so the server sends the same page to everyone.
  let appBetaLive = $state(false);
  onMount(() => { appBetaLive = appleAppBetaEnabled(location.search); });
</script>

<div class="om-landing" data-testid="landing-page" lang={language}>
  <DayRail />
  <SiteHeader {appBaseUrl} {websiteBaseUrl} {language} {languageMode} landing />
  <main>
    <section class="hero"><div class="in">
      <div>
        <h1>{copy.hero.title}</h1>
        <p class="big">{copy.hero.text}</p>
        <div class="cta"><a class="go" data-main-button href={appUrl} data-testid="landing-hero-open"><Icon name="leave" />{copy.openMates}</a><a class="lt" href="#day">{copy.hero.day}</a></div>
        <p class="nt">{copy.hero.note} <a href="#prices">{copy.hero.pay}</a></p>
      </div>
      <div class="glow"><div class="ph"><video poster="/site/call.jpg" muted loop playsinline preload="none" aria-label={copy.hero.label} use:film={'/site/call.mp4'}></video></div></div>
    </div></section>
    <Moment moment={copy.morning} right id="day" soon={copy.hero.soonShort} />
    <Moment moment={copy.ask} soon={copy.hero.soonShort} />
    <Moment moment={copy.draw} right />
    <section class="gal"><div class="in">
      <div class="hr"><span class="hic"><Icon name="grid" width={2} /></span></div>
      <h2>{copy.gallery.title}</h2>
      <p class="big">{copy.gallery.text}</p>
      <div class="gr">{#each gallery as name (name)}<figure><img src={name === 'moon' ? `/site/site-moon-${language}.webp` : `/site/${name}.webp`} alt="" loading="lazy" decoding="async" /><figcaption>{copy.gallery.items[name]}</figcaption></figure>{/each}</div>
    </div></section>
    <Moment moment={copy.flow} soon={copy.hero.soonShort} />
    {#if events.length}
      <section class="gal" data-testid="landing-events"><div class="in">
        <div class="hr"><span class="hic"><Icon name="cal" width={2} /></span></div>
        <h2>{copy.events}</h2>
        <div class="gr">{#each events as event (event.id)}<a class="ev" href={event.href} data-testid="landing-event"><figure>{#if event.image}<img src={event.image} alt="" loading="lazy" decoding="async" />{/if}<figcaption>{event.title}</figcaption></figure><small>{event.label}</small></a>{/each}</div>
      </div></section>
    {/if}
    <div class="dusk">
      <Moment moment={copy.evening} right first soon={copy.hero.soonShort} />
      <section class="mo" id="private"><div class="in" style="display:block">
        <div class="hr"><span class="hic"><Icon name="lock" width={2} /></span></div>
        <h2>{copy.facts.title}</h2>
        <div class="facts">{#each copy.facts.items as fact (fact.title)}<div><span class="hic"><Icon name={fact.icon} width={2} /></span><h3>{fact.title}</h3><p>{fact.text}</p></div>{/each}</div>
      </div></section>
      <section class="mo"><div class="in" style="display:block">
        <div class="hr"><span class="hic"><Icon name="devices" width={2} /></span></div>
        <h2>{copy.devices.title}</h2>
        <p class="big">{copy.devices.text}</p>
        <div class="dev"><div class="lp"><img src="/site/laptop-evening.webp" width="1800" height="1125" alt={copy.devices.laptop} loading="lazy" /></div><div class="ph"><img src="/site/dark.webp" width="780" height="1688" alt={copy.devices.phone} loading="lazy" /></div></div>
      </div></section>
      {#if appBetaLive}
        <section class="mo ap" id="get-the-app" aria-labelledby="get-the-app-title" data-testid="landing-get-the-app-section"><div class="in">
          <div><div class="hr"><span class="hic"><Icon name="dl" width={2} /></span><h3>{beta.appBetaBadge}</h3></div><h2 id="get-the-app-title">{beta.appBetaTitle}</h2><p class="big">{beta.appBetaBody}</p></div>
          <div>
            <ol>{#each [beta.appBetaStep1, beta.appBetaStep2, beta.appBetaStep3] as step (step)}<li>{step}</li>{/each}</ol>
            <div class="cta"><a class="go" data-main-button href={TESTFLIGHT_PUBLIC_URL} target="_blank" rel="noopener noreferrer" data-testid="landing-testflight-link"><Icon name="dl" />{beta.appBetaCta}</a></div>
            <p class="nt">{beta.appBetaNote}</p>
            <p class="nt" data-testid="landing-android-note">{beta.appBetaAndroid}</p>
          </div>
        </div></section>
      {/if}
      <Prices {appBaseUrl} {language} />
      <section class="end"><div class="in">
        <svg class="moon" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="92" fill="#f4ecd3" /><path d="M100 8a92 92 0 010 184 120 120 0 000-184z" fill="#e6dbbb" /><circle cx="66" cy="70" r="17" fill="#e0d5b5" /><circle cx="118" cy="132" r="12" fill="#d8ccaa" /><circle cx="104" cy="52" r="8" fill="#e0d5b5" /></svg>
        <h2 style="max-width:11em">{copy.end}</h2>
        <div class="cta"><a class="go" data-main-button href={appUrl}><Icon name="leave" />{copy.openMates}</a></div>
        <SiteFooter {appBaseUrl} {language} {languageMode} landing languageUrls={{ en: '/?lang=en', de: '/?lang=de' }} automaticUrl="/" />
      </div></section>
    </div>
  </main>
</div>
