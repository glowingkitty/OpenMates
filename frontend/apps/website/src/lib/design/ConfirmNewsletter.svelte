<!--
  Newsletter confirmation. The token from the address is sent only after an explicit press, so
  automatic link previews cannot use it up. The Signal invitation appears only once the API confirmed.
-->
<script lang="ts">
  import { newsletterText, type NewsletterKey } from '@repo/public-site/data/newsletterLocale';
  import { confirmNewsletterSubscription } from '@repo/public-site/newsletterApi';
  import Icon from './Icon.svelte';
  import type { SiteLanguage } from './copy';

  let { apiBaseUrl, signalUrl, token, language }: { apiBaseUrl: string; signalUrl: string; token: string; language: SiteLanguage } = $props();
  let status = $state<'ready' | 'pending' | 'confirmed' | 'failed'>('ready');
  const t = (key: NewsletterKey) => newsletterText(language, key);

  async function confirm(): Promise<void> {
    if (status !== 'ready') return;
    status = 'pending';
    try {
      await confirmNewsletterSubscription(apiBaseUrl, token);
      status = 'confirmed';
    } catch {
      status = 'failed';
    }
  }
</script>

<main class="art in" data-testid="newsletter-confirmation">
  <div class="kind"><Icon name="ml" />Newsletter</div>
  <h1>{t('newsletter_public_confirmation_title')}</h1>
  {#if status === 'ready'}
    <p class="lead">{t('newsletter_public_confirmation_intro')}</p>
    <button class="go" data-main-button style="margin-top:26px" type="button" onclick={confirm} data-testid="newsletter-confirm-button"><Icon name="check" />{t('newsletter_public_confirm_button')}</button>
  {:else if status === 'pending'}
    <p class="lead" role="status">{t('newsletter_public_confirming')}</p>
  {:else if status === 'confirmed'}
    <p class="lead" role="status">{t('newsletter_public_confirmed')}</p>
    <a class="go" data-main-button style="margin-top:26px" href={signalUrl} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" data-testid="newsletter-signal-link"><Icon name="leave" />{t('newsletter_public_signal')}</a>
  {:else}
    <p class="lead" role="alert">{t('newsletter_public_invalid')}</p>
  {/if}
</main>
