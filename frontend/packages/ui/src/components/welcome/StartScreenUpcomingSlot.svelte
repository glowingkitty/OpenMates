<!--
  StartScreenUpcomingSlot.svelte — the single row below the start-screen row ("Continue
  where you left off"): the Apple app beta card or the next upcoming event or
  appointment, never both stacked (TASK-8596, owner 22 Dec).

  Both use the existing StartScreenUpcomingEntry pill, so the app card has exactly the
  appointment's height and style: one title line ("Get the app"), one subtitle line
  ("Beta for Apple devices"). The app card shows first; an item starting within 24 hours
  takes the slot instead (chooseStartSlot). Closing the card with the X (beside the
  pill, so the row stays the same height) frees the slot for the appointment and is
  remembered on this device for 180 days. The card is offered only in iPhone, iPad and
  Mac browsers, never inside the native app, once APPLE_APP_BETA_LIVE is on (or with
  ?apple_beta_preview=1). It is welcome content and never covers the message input.

  Spec: specifications/features/continue-carousel (continue-carousel.app-beta-card)
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { TESTFLIGHT_PUBLIC_URL, appleAppBetaEnabled, currentDeviceSignals, shouldOfferAppleBeta } from '@repo/public-site/appleBeta';
  import StartScreenUpcomingEntry from './StartScreenUpcomingEntry.svelte';
  import { getLucideIcon } from '../../utils/categoryUtils';
  import { chooseStartSlot, type StartSlotUpcoming } from '../../utils/startScreenSlot';
  import { text } from '@repo/ui';


  type Props = {
    upcoming: StartSlotUpcoming | null;
    /** Preview only: force the app card offer instead of detecting the device. */
    appOffered?: boolean;
    /** Preview only: a fixed clock. */
    now?: number;
  };

  let { upcoming, appOffered, now }: Props = $props();

  const DISMISS_KEY = 'openmates.startAppCard.dismissedAt';
  const DISMISS_DAYS = 180;
  const X = getLucideIcon('x');
  let offered = $state(false);
  let clock = $state(Date.now());

  function dismissedRecently(): boolean {
    const dismissedAt = Number(localStorage.getItem(DISMISS_KEY) ?? 0);
    return dismissedAt > 0 && Date.now() - dismissedAt < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  }

  onMount(() => {
    const detected = appleAppBetaEnabled(window.location.search) && shouldOfferAppleBeta(currentDeviceSignals());
    offered = (appOffered ?? detected) && !dismissedRecently();
    // An appointment that comes within 24 hours takes the slot without a reload.
    const timer = setInterval(() => (clock = Date.now()), 60_000);
    return () => clearInterval(timer);
  });

  let slot = $derived(chooseStartSlot({
    appOffered: offered,
    hasUpcoming: upcoming !== null,
    upcomingStartsAt: upcoming?.startsAt ?? null,
    now: now ?? clock,
  }));

  function openTestFlight(): void {
    window.open(TESTFLIGHT_PUBLIC_URL, '_blank', 'noopener,noreferrer');
  }

  function dismiss(): void {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    offered = false;
  }
</script>

{#if slot === 'app'}
  <div class="start-slot-row" data-testid="start-screen-upcoming-slot" data-slot="app">
    <div class="start-app-card" data-testid="start-screen-app-card">
      <StartScreenUpcomingEntry title={$text('chats.start_app_card.title')} timeLabel={$text('chats.start_app_card.hint')} appId="ai" icon="smartphone" category={null} variant="pill" onActivate={openTestFlight} />
      <button type="button" class="dismiss" aria-label={$text('chats.start_app_card.dismiss')} data-testid="start-screen-app-card-dismiss" onclick={dismiss}><X size={16} color="currentColor" /></button>
    </div>
  </div>
{:else if slot === 'upcoming' && upcoming}
  <div class="start-slot-row" data-testid="start-screen-upcoming-slot" data-slot="upcoming">
    <StartScreenUpcomingEntry title={upcoming.title} timeLabel={upcoming.timeLabel} appId={upcoming.appId} icon={upcoming.icon} category={upcoming.category} variant="pill" onActivate={upcoming.onActivate} />
  </div>
{/if}

<style>
  /* Narrow side padding: at 320px the pill plus the X need the width to keep both lines whole. */
  .start-slot-row { display: flex; justify-content: center; width: 100%; padding: 0 var(--spacing-2); box-sizing: border-box; pointer-events: auto; }
  .start-app-card { display: inline-flex; align-items: center; gap: var(--spacing-1); max-width: 100%; min-width: 0; }
  /* The X sits beside the pill: 32px circle, 44px tap area, no extra row height. */
  .dismiss { position: relative; display: inline-grid; place-items: center; flex: 0 0 32px; width: 32px; min-width: 32px; height: 32px; margin: 0; padding: 0; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-font-tertiary); cursor: pointer; filter: none; scale: 1; }
  .dismiss::before { content: ''; position: absolute; inset: -6px; }
  .dismiss:hover { background: var(--color-grey-25); }
</style>
