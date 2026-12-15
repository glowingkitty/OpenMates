<script lang="ts">
  import { text } from '../i18n/translations';
  import AssistantActivityGroup from './AssistantActivityGroup.svelte';
  import type { AgentContextEvent } from '../utils/agentContextEvents';

  let { event }: { event: AgentContextEvent } = $props();
</script>

{#if event.type !== 'project_authoring_recommendation' && event.type !== 'project_authoring_recommendations'}
<div class="context-message" data-testid="agent-context-message" data-context-type={event.type}>
  {#if event.type === 'memories_loaded'}
    <AssistantActivityGroup loadedMemories={event.memories} />
  {:else if event.type === 'rules_loaded'}
    <details data-testid="loaded-rules-details">
      <summary>{$text('memories.loaded', { values: { count: event.rules.length } })}</summary>
      <div class="rule-guides">
        {#each event.rules as rule (rule.id)}
          <section data-testid="applied-rule-guide">
            <h3>{rule.title}</h3>
            <p class="provenance">{$text(`memories.source_${rule.source}`)}{rule.app_id ? ` · ${rule.app_id}` : ''}{rule.project_id ? ` · ${rule.project_id}` : ''}</p>
            <p class="revision" data-testid="applied-rule-revision">{$text('rules.revision')} {rule.revision}</p>
            <pre data-testid="applied-rule-body">{rule.body}</pre>
          </section>
        {/each}
      </div>
    </details>
  {:else if event.type === 'chat_direction_correction'}
    <details data-testid="direction-correction-details">
      <summary>{event.notice}</summary>
      <pre data-testid="direction-correction-instruction">{event.instruction}</pre>
    </details>
  {/if}
</div>
{/if}

<style>
  .context-message { width: 100%; min-width: 0; color: var(--color-font-secondary); font-size: var(--font-size-small); }
  summary { cursor: pointer; padding: var(--spacing-3) 0; overflow-wrap: anywhere; }
  summary:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 3px; }
  .rule-guides { display: grid; gap: var(--spacing-5); }
  section { min-width: 0; border: 1px solid var(--color-grey-25); border-radius: var(--radius-4); padding: var(--spacing-5); background: var(--color-grey-10); }
  h3 { color: var(--color-font-primary); font-size: var(--font-size-small); margin: 0; }
  .provenance, .revision { overflow-wrap: anywhere; }
  .revision { font-family: var(--font-family-mono); }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; font-family: inherit; color: var(--color-font-primary); max-height: 32rem; overflow-y: auto; padding: var(--spacing-4); background: var(--color-grey-0); border-radius: var(--radius-4); }
</style>
