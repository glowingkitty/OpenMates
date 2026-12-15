<script lang="ts">
  import { text } from '../../i18n/translations';
  import type { ProjectCreationLocation } from '../../stores/projectCreationLocations';
  import SystemMessageNotice from '../SystemMessageNotice.svelte';

  let { entry }: { entry: ProjectCreationLocation } = $props();
  let destination = $state('');
  let seconds = $state(0);
  let machineName = $derived(entry.machines.find((machine) => machine.id === entry.selected)?.label);

  $effect(() => {
    const choose = entry.choose;
    if (!choose) return;
    destination = entry.machines[0]?.id ?? 'cloud';
    const deadline = Date.now() + entry.countdownSeconds * 1000;
    seconds = entry.countdownSeconds;
    const timer = setInterval(() => {
      seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (seconds === 0) {
        clearInterval(timer);
        choose(destination);
      }
    }, 100);
    return () => clearInterval(timer);
  });
</script>

<div class="location" data-testid="project-creation-location">
  {#if entry.choose}
    <label for={`project-location-${entry.requestId}`}>
      {$text('projects.choose_creation_location', { values: { name: entry.name } })}
    </label>
    <div class="controls">
      <select id={`project-location-${entry.requestId}`} bind:value={destination} data-testid="project-creation-destination">
        {#each entry.machines as machine (machine.id)}
          <option value={machine.id}>{machine.label}</option>
        {/each}
        <option value="cloud">{$text('projects.location_cloud')}</option>
      </select>
      <button type="button" data-testid="project-create-at-location" onclick={() => entry.choose?.(destination)}>
        {$text('projects.create_at_location_now')}
      </button>
    </div>
    <span class="countdown" data-testid="project-creation-countdown">
      {$text('projects.creation_location_countdown', { values: { seconds } })}
    </span>
  {:else}
    <SystemMessageNotice>
      <span role="status">{machineName
        ? $text('projects.creating_on_machine', { values: { machine: machineName } })
        : $text('projects.creating_in_cloud')}</span>
    </SystemMessageNotice>
  {/if}
</div>

<style>
  .location { display: grid; justify-items: center; gap: var(--spacing-8); }
  label { font-weight: 600; }
  .controls { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--spacing-8); }
  select {
    max-inline-size: 15rem;
    min-block-size: var(--spacing-24);
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-4);
    padding-inline: var(--spacing-6);
    background-color: var(--color-grey-0);
    color: var(--color-font-primary);
    font: inherit;
  }
  .countdown { font-size: var(--font-size-small); color: var(--color-font-secondary); }
</style>
