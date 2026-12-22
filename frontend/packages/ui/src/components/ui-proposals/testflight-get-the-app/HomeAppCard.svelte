<!--
  Proposal (option B, recommended): a small card below the start-screen row on
  iPhone/iPad, outside the native app. It reuses StartScreenUpcomingEntry (pill)
  and adds only a dismiss button; dismissal is remembered locally for 180 days.
-->
<script lang="ts">
  import StartScreenUpcomingEntry from '../../welcome/StartScreenUpcomingEntry.svelte';
  import { getLucideIcon } from '../../../utils/categoryUtils';
  let { onOpen = () => {}, onDismiss = () => {} }: { onOpen?: () => void; onDismiss?: () => void } = $props();
  const X = getLucideIcon('x');
</script>

<div class="home-app-card" data-testid="start-screen-app-card">
  <StartScreenUpcomingEntry title="Get the app for iPhone & iPad" timeLabel="Beta via TestFlight" appId="ai" icon="smartphone" category={null} variant="pill" onActivate={onOpen} />
  <button type="button" class="dismiss" aria-label="Dismiss" data-testid="start-screen-app-card-dismiss" onclick={onDismiss}><X size={16} color="currentColor" /></button>
</div>

<style>
  .home-app-card { display: inline-flex; align-items: center; gap: var(--spacing-2); max-width: 100%; }
  .dismiss { display: inline-grid; place-items: center; width: 32px; height: 32px; margin: 0; padding: 0; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-font-tertiary); cursor: pointer; filter: none; scale: 1; }
  .dismiss:hover { background: var(--color-grey-25); }
</style>
