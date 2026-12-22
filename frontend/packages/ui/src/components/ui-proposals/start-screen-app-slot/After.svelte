<!--
  Proposal: the single slot below the start row in its three states at phone width,
  rendered with the real StartScreenUpcomingSlot and StartScreenUpcomingEntry pill.
-->
<script lang="ts">
  import StartScreenUpcomingSlot from './Slot.svelte';

  const HOUR = 60 * 60 * 1000;
  const now = Date.now();
  const appointment = (timeLabel: string, startsAt: number) => ({
    title: 'Dentist appointment', timeLabel, appId: 'calendar', icon: 'calendar', category: null, startsAt, onActivate: () => {},
  });
  const states = [
    { label: '1. App card (appointment on Friday waits)', offered: true, upcoming: appointment('Friday, 15:30', now + 72 * HOUR) },
    { label: '2. After closing the card with the X', offered: false, upcoming: appointment('Friday, 15:30', now + 72 * HOUR) },
    { label: '3. Appointment due today takes the row', offered: true, upcoming: appointment('Today, 15:30', now + 3 * HOUR) },
  ];
</script>

<div class="slot-states">
  {#each states as state (state.label)}
    <section>
      <p>{state.label}</p>
      <StartScreenUpcomingSlot upcoming={state.upcoming} appOffered={state.offered} {now} />
    </section>
  {/each}
</div>

<style>
  .slot-states { display: flex; flex-direction: column; gap: var(--spacing-12); padding: var(--spacing-8) 0; }
  section { display: flex; flex-direction: column; gap: var(--spacing-4); }
  p { margin: 0 var(--spacing-8); font-size: var(--font-size-small); color: var(--color-font-secondary); }
</style>
