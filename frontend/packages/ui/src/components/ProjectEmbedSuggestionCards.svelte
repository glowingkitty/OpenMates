<script lang="ts">
  import type { ProjectEmbedSuggestion } from '../services/projectEmbedSuggestions';
  import { text } from '../i18n/translations';
  import Icon from './Icon.svelte';
  import { getAppGradientBackground } from './activeChatUtils';

  const labels: Record<string, string> = {
    docs: 'projects.quick_create_document_type', sheets: 'projects.quick_create_sheet_type',
    slides: 'projects.quick_create_slides_type', code: 'projects.quick_create_code_type',
  };

  let { entries, onSelect }: {
    entries: ProjectEmbedSuggestion[];
    onSelect: (entry: ProjectEmbedSuggestion) => void;
  } = $props();
</script>

{#each entries as embed (embed.embedId)}
  <button type="button" class="file-card" data-embed-id={embed.embedId} style:background={getAppGradientBackground(embed.appId)}
    data-testid="project-embed-search-result" onclick={() => onSelect(embed)}>
    <Icon name={embed.appId} type="app" size="24px" noAnimation noMargin />
    <span>
      <strong>{embed.title}</strong>
      <small>{$text(labels[embed.appId])} · {embed.projectName}</small>
    </span>
  </button>
{/each}

<style>
  .file-card {
    display: flex;
    align-items: center;
    flex: none;
    gap: var(--spacing-4);
    min-height: 48px;
    max-width: 250px;
    padding: var(--spacing-4) var(--spacing-6);
    border-radius: 12px;
    text-align: start;
  }
  span { display: grid; min-width: 0; gap: var(--spacing-2); }
  strong, small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
