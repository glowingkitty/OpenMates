<!--
  Newsletter sign-up in the website design. The three choices, the double opt-in and the neutral
  answer are unchanged: a submit never claims that the address is subscribed, Apple beta updates
  start unchecked, and nothing is stored in the browser.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { appleAppBetaEnabled } from '@repo/public-site/appleBeta';
  import { newsletterText, type NewsletterKey } from '@repo/public-site/data/newsletterLocale';
  import { requestNewsletterSubscription, type NewsletterChoices } from '@repo/public-site/newsletterApi';
  import Icon from './Icon.svelte';
  import { siteCopy, type SiteLanguage } from './copy';

  let { apiBaseUrl, language }: { apiBaseUrl: string; language: SiteLanguage } = $props();
  const copy = $derived(siteCopy[language].newsletter);
  const t = (key: NewsletterKey) => newsletterText(language, key);
  let email = $state('');
  let choices = $state<NewsletterChoices>({ openmates_events: true, software_updates: true, apple_beta_updates: false });
  let status = $state<'ready' | 'sending' | 'requested' | 'failed'>('ready');
  let askAppleBeta = $state(true);
  onMount(() => { askAppleBeta = !appleAppBetaEnabled(location.search); });

  async function subscribe(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (status === 'sending') return;
    status = 'sending';
    try {
      await requestNewsletterSubscription(apiBaseUrl, email, { ...choices }, language, document.documentElement.dataset.theme === 'dark');
      status = 'requested';
      email = '';
    } catch {
      status = 'failed';
    }
  }
</script>

<section class="sub" id="newsletter" aria-labelledby="newsletter-title" data-testid="landing-newsletter">
  <span class="si"><Icon name="ml" /></span>
  <div><h2 id="newsletter-title">{copy.title}</h2><p>{copy.text}</p></div>
  {#if status === 'requested'}
    <p class="done" role="status" data-testid="newsletter-requested">{t('newsletter_public_neutral')}</p>
  {:else}
    <form onsubmit={subscribe}>
      <span class="row">
        <input id="newsletter-email" type="email" autocomplete="email" required bind:value={email} disabled={status === 'sending'} placeholder={t('newsletter_public_email_placeholder')} aria-label={t('newsletter_public_email')} />
        <button class="go" data-main-button type="submit" disabled={status === 'sending'}><Icon name="ml" />{status === 'sending' ? t('newsletter_public_sending') : t('newsletter_public_subscribe')}</button>
      </span>
      <fieldset>
        <legend>{t('newsletter_public_choices')}</legend>
        <label><input type="checkbox" bind:checked={choices.openmates_events} />{t('newsletter_public_events')}</label>
        <label><input type="checkbox" bind:checked={choices.software_updates} />{t('newsletter_public_software')}</label>
        {#if askAppleBeta}<label><input type="checkbox" bind:checked={choices.apple_beta_updates} />{t('newsletter_public_apple_beta')}</label>{/if}
      </fieldset>
      {#if status === 'failed'}<p class="error" role="alert">{t('newsletter_public_request_error')}</p>{/if}
      <p class="note">{t('newsletter_public_privacy_note')} <a href={`/legal/privacy?lang=${language}`}>{t('newsletter_public_privacy_link')}</a></p>
    </form>
  {/if}
</section>
