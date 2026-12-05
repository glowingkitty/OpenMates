<!-- figma-visual-proof: not-required — verified in the component preview (chat-project-folder-card spec). -->
<!--
  Folder card of a chat reply that wrote more than five Project files (Specification
  assertion projects.agentic.folder-card). Finished files appear as a folder tree in
  the look of the Project read-reference card; a file that is still streaming stays a
  live code card in the SAME horizontal, scrollable row as the folder card (folder card first,
  never stacked below it) until it finishes.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { text } from '@repo/ui';
  import type { ProjectFolderItem } from './chatProjectFolderCardTypes';
  import CodeEmbedPreview from '../code/CodeEmbedPreview.svelte';
  import { chatSyncService } from '../../../services/chatSyncService';

  interface Props {
    items: ProjectFolderItem[];
    isMobile?: boolean;
    /** Opens the normal code fullscreen of one file embed (the path a code card click uses). */
    onOpenFile: (item: ProjectFolderItem) => void;
    /** Re-reads one file embed after it finished streaming. */
    refreshItem?: (item: ProjectFolderItem) => Promise<ProjectFolderItem>;
  }

  let { items, isMobile = false, onOpenFile, refreshItem }: Props = $props();
  let live = $state<ProjectFolderItem[]>([]);
  $effect(() => { live = items; });

  const done = $derived(live.filter((item) => item.status !== 'processing'));
  const streaming = $derived(live.filter((item) => item.status === 'processing'));

  type Row = { kind: 'folder'; key: string; name: string; depth: number }
    | { kind: 'file'; key: string; name: string; depth: number; item: ProjectFolderItem };
  const rows = $derived.by(() => {
    const result: Row[] = [];
    const seen = new Set<string>();
    for (const item of [...done].sort((a, b) => a.path.localeCompare(b.path))) {
      const parts = item.path.split('/');
      parts.slice(0, -1).forEach((name, depth) => {
        const key = parts.slice(0, depth + 1).join('/');
        if (!seen.has(key)) { seen.add(key); result.push({ kind: 'folder', key, name, depth }); }
      });
      result.push({ kind: 'file', key: item.embedId, name: parts[parts.length - 1], depth: parts.length - 1, item });
    }
    return result;
  });

  onMount(() => {
    if (!refreshItem) return;
    const listener = (event: Event) => {
      const embedId = (event as CustomEvent<{ embed_id?: string }>).detail?.embed_id;
      const current = live.find((item) => item.embedId === embedId && item.status === 'processing');
      if (!current) return;
      void refreshItem(current).then((next) => {
        live = live.map((item) => (item.embedId === next.embedId ? next : item));
      });
    };
    chatSyncService.addEventListener('embedUpdated', listener);
    return () => chatSyncService.removeEventListener('embedUpdated', listener);
  });
</script>

<div class="project-folder-card" data-testid="chat-project-folder-card-wrapper" data-folder-card-row="true">
  {#if done.length > 0}
    <div class="folder-card" data-testid="chat-project-folder-card">
      <strong data-testid="chat-project-folder-card-title">{$text('embeds.projects.folder_card.files', { values: { count: done.length } })}</strong>
      <div class="tree">
        {#each rows as row (row.key)}
          {#if row.kind === 'folder'}
            <span class="tree-row" style:padding-inline-start={`${row.depth * 0.9}rem`}>
              <span class="tree-icon folder" aria-hidden="true"></span>
              <span class="tree-name">{row.name}</span>
            </span>
          {:else}
            <button
              type="button" class="tree-row file" data-testid="chat-project-folder-card-file"
              style:padding-inline-start={`${row.depth * 0.9}rem`} title={row.item.path}
              onclick={(event) => { event.stopPropagation(); onOpenFile(row.item); }}
            >
              <span class="tree-icon" aria-hidden="true"></span>
              <span class="tree-name">{row.name}</span>
              <span class="state" class:changed={row.item.change === 'changed'} data-testid="chat-project-folder-card-file-state">{row.item.change === 'changed'
                ? $text('embeds.projects.folder_card.state_changed')
                : $text('embeds.projects.folder_card.state_new')}</span>
            </button>
          {/if}
        {/each}
      </div>
    </div>
  {/if}
  {#each streaming as item (item.embedId)}
    <div class="live" data-testid="chat-project-folder-card-live">
      <CodeEmbedPreview
        id={item.embedId} language={item.language ?? 'text'} filename={item.path} lineCount={item.lineCount ?? 0}
        status="processing" {isMobile} onFullscreen={() => onOpenFile(item)} codeContent={item.codeContent ?? ''}
      />
    </div>
  {/each}
</div>

<style>
  .project-folder-card { display: flex; width: 100%; max-width: 100%; flex-direction: row; flex-wrap: nowrap; align-items: flex-start; gap: var(--spacing-4); overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin; padding-bottom: var(--spacing-2); }
  .folder-card { display: flex; flex: 0 0 auto; width: min(480px, 85%); max-width: 480px; min-width: 0; flex-direction: column; gap: var(--spacing-3);
    box-sizing: border-box; padding: var(--spacing-6); border-radius: var(--radius-5); background: var(--color-grey-20); }
  strong { color: var(--color-font-primary); font-size: var(--font-size-sm); font-weight: 600; }
  .tree { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
  .tree-row { display: flex; min-width: 0; min-height: 1.4rem; box-sizing: border-box; align-items: center; gap: var(--spacing-2); color: var(--color-font-secondary); font-size: var(--font-size-xs); }
  /* Reset the app's global button look (shadow, margin, padding, min sizes) so a file row matches a folder row. */
  button.file { all: unset; box-sizing: border-box; display: flex; width: 100%; min-width: 0; align-items: center; gap: var(--spacing-2);
    padding-block: 2px; color: var(--color-font-secondary); font-size: var(--font-size-xs); cursor: pointer; }
  button.file:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 2px; border-radius: var(--radius-2); }
  button.file:hover .tree-name { color: var(--color-font-primary); text-decoration: underline; }
  .tree-name { overflow: hidden; text-shadow: none; min-width: 0; flex: 1 1 auto; text-overflow: ellipsis; white-space: nowrap; }
  .tree-icon { display: inline-block; flex: 0 0 auto; width: 0.9rem; height: 0.9rem; background: currentColor; -webkit-mask: var(--icon-url-docs, var(--icon-url-files)) center / contain no-repeat; mask: var(--icon-url-docs, var(--icon-url-files)) center / contain no-repeat; }
  .tree-icon.folder { -webkit-mask: var(--icon-url-files) center / contain no-repeat; mask: var(--icon-url-files) center / contain no-repeat; }
  .state { flex: 0 0 auto; padding: 0 var(--spacing-3); border-radius: var(--radius-8); background: var(--color-grey-30); color: var(--color-font-secondary); font-size: var(--font-size-xxs, 0.7rem); font-weight: 600; line-height: 1.5; box-shadow: none; text-shadow: none; }
  .state.changed { color: var(--color-font-primary); }
  .live { flex: 0 0 auto; width: 300px; max-width: 85%; }
</style>
