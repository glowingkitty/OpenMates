<script lang="ts">
  // figma-visual-proof: not-required (test or fixture change only, no visual change)
  import type { Snippet } from 'svelte';
  // Stands in for UnifiedEmbedFullscreen, which owns the overlay, the follow-up
  // composer and hands submissions to the result component through `followupSubmit`.
  let { followupSubmit, content }: { followupSubmit?: (value: string, files: File[]) => Promise<boolean>; content?: Snippet } = $props();
</script>
<div class="unified-embed-fullscreen-overlay">
  {#if content}{@render content()}{/if}
  {#if followupSubmit}<button data-testid="result-fullscreen-shell-followup" onclick={() => void followupSubmit('Find another option', [])}>Follow up</button>{/if}
</div>
