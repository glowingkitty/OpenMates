<!-- Quiet footer of every website page: channels, a few links and the language switch. -->
<script lang="ts">
  import { negotiateLanguage, saveBrowserPreference } from '@repo/public-site/languagePreference';
  import Icon from './Icon.svelte';
  import { siteCopy, type SiteLanguage } from './copy';
  import { socialChannels } from './icons';

  interface Props {
    appBaseUrl: string; language: SiteLanguage; languageMode: 'manual' | 'account' | 'auto'; landing?: boolean;
    /** This page in each language. */
    languageUrls: Record<SiteLanguage, string>;
    /** This page without a language in its address; missing when the address itself carries the language. */
    automaticUrl?: string;
  }
  let { appBaseUrl, language, languageMode, landing = false, languageUrls, automaticUrl }: Props = $props();
  const copy = $derived(siteCopy[language]);
  const names: Record<SiteLanguage, string> = { en: 'English', de: 'Deutsch' };
  let menu: HTMLDetailsElement;

  function automatic(): void {
    saveBrowserPreference({ mode: 'auto' });
    const next = negotiateLanguage(navigator.languages, ['en', 'de']) as SiteLanguage;
    window.location.href = automaticUrl ?? languageUrls[next];
  }
</script>

<svelte:document
  onclick={(event) => { if (menu.open && !menu.contains(event.target as Node)) menu.open = false; }}
  onkeydown={(event) => { if (event.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary')?.focus(); } }}
/>
<footer class="site-footer" data-testid="site-footer">
  <div class={landing ? 'fi' : 'in'}>
    <div class="so" role="group" aria-label={copy.channels}>
      {#each socialChannels as channel (channel.label)}
        <!-- Repository-owned path data from icons.ts. -->
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        <a href={channel.href} target="_blank" rel="noopener noreferrer" aria-label={channel.label}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html channel.icon}</svg></a>
      {/each}
    </div>
    <nav aria-label={copy.footer}>
      <a href={language === 'de' ? '/de/news' : '/news'}>{copy.news}</a>
      <a href={`${appBaseUrl}/docs`}>{copy.docs}</a>
      <a href="mailto:press@openmates.org">{copy.press}</a>
      <a href={`/legal/privacy?lang=${language}`}>{copy.privacy}</a>
      <a href={`/legal/terms?lang=${language}`}>{copy.terms}</a>
      <a href={`/legal/imprint?lang=${language}`}>{copy.imprint}</a>
    </nav>
    <details class="lang" bind:this={menu}>
      <summary aria-label={`${copy.language}: ${names[language]}`} data-testid="landing-language-button"><Icon name="globe" />{names[language]}</summary>
      <div class="language-options" data-testid="landing-language-panel">
        <button type="button" aria-current={languageMode === 'auto' ? 'true' : undefined} data-testid="landing-language-auto" onclick={automatic}>{copy.automatic}</button>
        {#each ['en', 'de'] as const as code (code)}
          <a href={languageUrls[code]} lang={code} hreflang={code} data-sveltekit-reload aria-current={languageMode !== 'auto' && language === code ? 'true' : undefined} onclick={() => saveBrowserPreference({ mode: 'manual', language: code })}>{names[code]}</a>
        {/each}
      </div>
    </details>
  </div>
</footer>
