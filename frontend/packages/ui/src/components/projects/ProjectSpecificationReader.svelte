<!-- Reader and exact-revision approval for a Specification opened from Project Files. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { text } from '../../i18n/translations';
  import type { ProjectViewModel } from '../../services/projectService';
  import {
    approveProjectSpecification, openProjectSpecification, type OpenedSpecification,
  } from '../../services/projectSpecificationService';
  import { refreshPresentationAfterSpecificationApproval } from '../../services/projectPresentationService';
  import SpecificationEmbedFullscreen from '../embeds/specifications/SpecificationEmbedFullscreen.svelte';

  let { project, specificationId, onClose, onApproved, onProjectUpdated }: {
    project: ProjectViewModel;
    specificationId: string;
    onClose: () => void;
    onApproved: () => void;
    /** Receives the Project after the first approval refreshed its description, icon and category. */
    onProjectUpdated: (project: ProjectViewModel) => void;
  } = $props();
  let opened = $state<OpenedSpecification | null>(null);
  let actionFailed = $state(false);
  let generation = 0;

  async function open(id: string, revisionId?: string): Promise<void> {
    const request = ++generation;
    actionFailed = false;
    try {
      const loaded = await openProjectSpecification(project, id, revisionId);
      if (request === generation) opened = loaded;
    } catch (error) {
      console.error('[ProjectSpecificationReader] open failed:', error);
      if (request === generation) actionFailed = true;
    }
  }
  async function approve(revisionId: string, contentHash: string): Promise<void> {
    if (!opened) return;
    actionFailed = false;
    const id = opened.id;
    try {
      const approved = opened.document;
      await approveProjectSpecification(project, id, revisionId, contentHash);
      await open(id, revisionId);
      onApproved();
      void refreshPresentation(approved.title, approved.summary);
    } catch (error) { console.error('[ProjectSpecificationReader] approve failed:', error); actionFailed = true; }
  }
  // The approval itself succeeded; a failed tile refresh is reported, not shown as an approval error.
  async function refreshPresentation(title: string, summary: string): Promise<void> {
    try {
      const updated = await refreshPresentationAfterSpecificationApproval(project, { title, summary });
      if (updated !== project) onProjectUpdated(updated);
    } catch (error) { console.error('[ProjectSpecificationReader] presentation refresh failed:', error); }
  }
  onMount(() => {
    void open(specificationId);
    return () => { generation += 1; };
  });
</script>

{#if actionFailed}
  <p class="spec-error" role="alert" data-testid="project-specifications-action-error">
    {$text('specifications.project.action_error')}
    <button type="button" data-testid="project-specification-reader-retry" onclick={() => void open(specificationId)}>{$text('specifications.project.retry')}</button>
  </p>
{/if}
{#if opened}
  <SpecificationEmbedFullscreen
    document={opened.document}
    revisions={opened.revisions}
    currentRevisionId={opened.currentRevisionId}
    viewedRevisionId={opened.viewedRevisionId}
    approval={opened.approval}
    onApprove={(revisionId, contentHash) => void approve(revisionId, contentHash)}
    onSelectRevision={(revisionId) => { if (opened) void open(opened.id, revisionId); }}
    {onClose}
  />
{/if}

<style>
  .spec-error { color: var(--color-error, #c0392b); margin-top: var(--spacing-8); }
</style>
