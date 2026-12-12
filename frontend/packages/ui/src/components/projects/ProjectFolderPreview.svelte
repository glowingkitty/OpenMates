<!--
  figma-visual-proof: not-required — moved unchanged out of ProjectsPage (the Projects workspace folder tile);
  same markup and styles, checked on its /dev/preview page.
  The Projects workspace folder tile: folder name, a count, the first three entries and "+ N more".
  Shared so every place that shows a Project folder uses the one look.
-->
<script lang="ts">
  import UnifiedEmbedPreview from '../embeds/UnifiedEmbedPreview.svelte';

  /** Entries listed before "+ N more" (owner, 6 Dec: 5 rows fill the tile's height). */
  const VISIBLE_ROWS = 5;

  export interface ProjectFolderPreviewEntry {
    kind: 'file' | 'folder';
    name: string;
    detail?: string;
  }

  interface Props {
    id: string;
    name: string;
    statusText: string;
    entries: ProjectFolderPreviewEntry[];
    onFullscreen: () => void;
  }

  let { id, name, statusText, entries, onFullscreen }: Props = $props();
</script>

<UnifiedEmbedPreview
  {id}
  presentationOnly
  appId="files"
  skillId="file"
  skillIconName="files"
  appIconName="files"
  status="finished"
  skillName={name}
  customStatusText={statusText}
  showSkillIcon={false}
  {onFullscreen}
>
  {#snippet details()}
    <span class="folder-card-contents">
      {#each entries.slice(0, VISIBLE_ROWS) as entry (`${entry.kind}:${entry.name}`)}
        <span class="folder-child-row" data-testid="project-folder-child"><span class:child-folder={entry.kind === 'folder'} class="folder-child-icon" aria-hidden="true"></span><span>{entry.name}</span><small>{entry.detail ?? ''}</small></span>
      {:else}
        <span class="folder-empty-row">Empty folder</span>
      {/each}
      {#if entries.length > VISIBLE_ROWS}
        <span class="folder-more-row">+ {entries.length - VISIBLE_ROWS} more files &amp; folders</span>
      {/if}
    </span>
  {/snippet}
</UnifiedEmbedPreview>

<style>
  .folder-child-row > span:nth-child(2) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .folder-child-icon {
    display: inline-block;
    flex: 0 0 auto;
    width: 0.9rem;
    height: 0.9rem;
    color: var(--color-font-secondary);
    background: currentColor;
    -webkit-mask: var(--icon-url-files) center / contain no-repeat;
    mask: var(--icon-url-files) center / contain no-repeat;
  }

  .folder-child-icon:not(.child-folder) { -webkit-mask: var(--icon-url-docs, var(--icon-url-files)) center / contain no-repeat; mask: var(--icon-url-docs, var(--icon-url-files)) center / contain no-repeat; }

  .folder-card-contents {
    display: grid;
    align-content: center;
    gap: var(--spacing-2);
    min-width: 0;
    padding: var(--spacing-8) var(--spacing-12);
    /* Same row height in a chat reply as in the Projects workspace (the reply text's taller line height would push "+ N more" out). */
    line-height: normal;
  }

  .folder-child-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--spacing-2);
    color: var(--color-font-secondary);
    font-size: var(--font-size-xs);
  }

  .folder-child-row small { color: inherit; font-size: var(--font-size-xxs); }
  .folder-empty-row { color: var(--color-font-secondary); font-size: var(--font-size-xs); }
  .folder-more-row { color: var(--color-font-secondary); font-size: var(--font-size-xs); font-weight: 700; }
</style>
