<!--
  Proposal copy of the start-screen slot (welcome/StartScreenUpcomingSlot.svelte once
  approved): the app card or the next appointment, one row, both with the unchanged
  StartScreenUpcomingEntry pill. The preview forces the offer instead of detecting the device.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { TESTFLIGHT_PUBLIC_URL } from '@repo/public-site/appleBeta';
  import StartScreenUpcomingEntry from '../../welcome/StartScreenUpcomingEntry.svelte';
  import { getLucideIcon } from '../../../utils/categoryUtils';

  type StartSlotUpcoming = {
    title: string;
    timeLabel: string;
    appId: string;
    icon: string | null;
    category: string | null;
    /** Start time (ms since epoch), or null when unknown. */
    startsAt: number | null;
    onActivate: () => void;
  };

  type Props = {
    upcoming: StartSlotUpcoming | null;
    /** Preview only: force the app card offer instead of detecting the device. */
    appOffered?: boolean;
    /** Preview only: a fixed clock. */
    now?: number;
  };

  let { upcoming, appOffered, now }: Props = $props();

  const X = getLucideIcon('x');
  let offered = $state(false);
  let clock = $state(Date.now());

  onMount(() => {
    offered = appOffered ?? false;
    const timer = setInterval(() => (clock = Date.now()), 60_000);
    return () => clearInterval(timer);
  });

  // Same rule as the proposed utils/startScreenSlot.ts chooseStartSlot().
  function chooseStartSlot({ appOffered, hasUpcoming, upcomingStartsAt, now }: { appOffered: boolean; hasUpcoming: boolean; upcomingStartsAt: number | null; now: number }): 'app' | 'upcoming' | null {
    if (!appOffered) return hasUpcoming ? 'upcoming' : null;
    return hasUpcoming && upcomingStartsAt !== null && upcomingStartsAt - now <= 24 * 60 * 60 * 1000 ? 'upcoming' : 'app';
  }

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
    offered = false;
  }
</script>

{#if slot === 'app'}
  <div class="start-slot-row" data-testid="start-screen-upcoming-slot" data-slot="app">
    <div class="start-app-card" data-testid="start-screen-app-card">
      <StartScreenUpcomingEntry title={'Get the app'} timeLabel={'Beta for Apple devices'} appId="ai" icon="smartphone" category={null} variant="pill" onActivate={openTestFlight} />
      <button type="button" class="dismiss" aria-label={'Hide app hint'} data-testid="start-screen-app-card-dismiss" onclick={dismiss}><X size={16} color="currentColor" /></button>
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
