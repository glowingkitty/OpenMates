<!--
  UI proposal (owner review 6 Dec, receipt ad308c800f611f0c): "Open in Project" as a round
  Projects-icon button in the fullscreen header beside More and Close, in the existing round
  header button style; on narrow bars it is the "Open in Project" entry in More. Without the
  grey floating button the first code line sits right below the header.
  The real CodeEmbedFullscreen with the header placement switched on; no new styles.
-->
<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import CodeEmbedFullscreen from '../../embeds/code/CodeEmbedFullscreen.svelte';

  type FullscreenProps = ComponentProps<typeof CodeEmbedFullscreen>;
  let { data, onClose, embedId, projectFileLink, diffFileText = null, hasPreviousEmbed = false, hasNextEmbed = false,
    onNavigatePrevious, onNavigateNext }: FullscreenProps = $props();
</script>

<div class="proposal-root" data-proposal="open-in-project-header">
  <CodeEmbedFullscreen {data} {onClose} {embedId} {projectFileLink} {diffFileText} {hasPreviousEmbed} {hasNextEmbed}
    {onNavigatePrevious} {onNavigateNext} openInProjectPlacement="header" />
</div>

<style>
  /* Layout-neutral wrapper: the fullscreen keeps the preview page's full-page frame. */
  .proposal-root { display: contents; }
  /* Proposed: without the floating button the first code line sits right below the header. */
  .proposal-root :global(.code-fullscreen-container) { margin-top: 0; }
</style>
