<!--
  StartScreenAppCard.svelte — the start-screen card for the public Apple app beta
  (TASK-8596, approved as option B on /dev/preview/compare/testflight-get-the-app).

  Sits below the Chats start row ("Continue where you left off") in iPhone, iPad and
  Mac browsers, never inside the native app, once APPLE_APP_BETA_LIVE is on (or with
  ?apple_beta_preview=1). It reuses the StartScreenUpcomingEntry pill and adds only a
  dismiss button; dismissal is remembered on this device for 180 days. It is part of
  the welcome content and never covers or replaces the message input.

  Spec: specifications/features/continue-carousel (continue-carousel.app-beta-card)
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { TESTFLIGHT_PUBLIC_URL, appleAppBetaEnabled, currentDeviceSignals, shouldOfferAppleBeta } from '@repo/public-site/appleBeta';
  import StartScreenUpcomingEntry from './StartScreenUpcomingEntry.svelte';
  import { getLucideIcon } from '../../utils/categoryUtils';
  import { text } from '@repo/ui';

  const DISMISS_KEY = 'openmates.startAppCard.dismissedAt';
  const DISMISS_DAYS = 180;
  const X = getLucideIcon('x');
  let visible = $state(false);

  function dismissedRecently(): boolean {
    const dismissedAt = Number(localStorage.getItem(DISMISS_KEY) ?? 0);
    return dismissedAt > 0 && Date.now() - dismissedAt < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  }

  onMount(() => {
    visible = appleAppBetaEnabled(window.location.search) && shouldOfferAppleBeta(currentDeviceSignals()) && !dismissedRecently();
  });

  function openTestFlight(): void {
    window.open(TESTFLIGHT_PUBLIC_URL, '_blank', 'noopener,noreferrer');
  }

  function dismiss(): void {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    visible = false;
  }
</script>

{#if visible}
  <div class="start-app-card-row">
    <div class="start-app-card" data-testid="start-screen-app-card">
      <StartScreenUpcomingEntry title={$text('chats.start_app_card.title')} timeLabel={$text('chats.start_app_card.hint')} appId="ai" icon="smartphone" category={null} variant="pill" fill onActivate={openTestFlight} />
      <button type="button" class="dismiss" aria-label={$text('chats.start_app_card.dismiss')} data-testid="start-screen-app-card-dismiss" onclick={dismiss}><X size={16} color="currentColor" /></button>
    </div>
  </div>
{/if}

<style>
  .start-app-card-row { display: flex; flex-shrink: 0; justify-content: center; width: 100%; padding: 0 var(--spacing-8); box-sizing: border-box; pointer-events: auto; }
  /* A definite width: the pill (fill) takes it, the full sentence wraps inside it, the hint sits below. */
  .start-app-card { display: flex; flex-shrink: 0; align-items: center; gap: var(--spacing-2); width: 100%; max-width: 460px; }
  .dismiss { display: inline-grid; place-items: center; flex: 0 0 32px; width: 32px; min-width: 32px; height: 32px; margin: 0; padding: 0; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-font-tertiary); cursor: pointer; filter: none; scale: 1; }
  .dismiss:hover { background: var(--color-grey-25); }
</style>
