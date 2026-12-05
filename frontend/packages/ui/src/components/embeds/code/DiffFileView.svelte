<!--
  frontend/packages/ui/src/components/embeds/code/DiffFileView.svelte

  Renders diff view lines as a normal file view: real line numbers, syntax
  highlighting, added lines green, removed lines red, gap markers between
  hunks. Never shows +/-/@@ text. Shared by the code card and the fullscreen.
  figma-visual-proof: not-required. Reuses the code viewer line styling.
-->
<script lang="ts">
  import { highlightToLines } from './codeHighlighting';
  import { firstChangeIndex, type DiffFileLine } from './diffFileView';

  interface Props {
    lines: DiffFileLine[];
    language?: string;
    /** Scroll the first changed line into view (fullscreen). */
    scrollToChange?: boolean;
    testId?: string;
  }
  let { lines, language = '', scrollToChange = false, testId = 'diff-file-view' }: Props = $props();

  let html = $derived(highlightToLines(lines.map((line) => line.text).join('\n'), language));
  let container: HTMLElement | null = $state(null);

  $effect(() => {
    if (!scrollToChange || !container) return;
    const index = firstChangeIndex(lines);
    const row = container.querySelectorAll('.diff-line')[Math.max(0, index - 3)] as HTMLElement | undefined;
    if (row) container.scrollTop = row.offsetTop - container.offsetTop;
  });
</script>

<div class="diff-lines" bind:this={container} data-testid={testId}>
  {#each lines as line, i}
    {#if line.kind === 'gap'}
      <div class="diff-line diff-gap" data-kind="gap" aria-hidden="true">
        <span class="diff-gutter">⋯</span><span class="diff-text"></span>
      </div>
    {:else}
      <div class="diff-line diff-{line.kind}" data-kind={line.kind}>
        <span class="diff-gutter" aria-hidden="true">{line.kind === 'removed' ? '' : line.new_line}</span>
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        <code class="diff-text">{@html html[i] ?? ''}</code>
      </div>
    {/if}
  {/each}
</div>

<style>
  .diff-lines {
    width: 100%;
    overflow: auto;
    font-size: var(--font-size-small);
    line-height: 1.6;
    font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', 'Consolas', monospace;
  }
  .diff-line { display: flex; align-items: baseline; min-width: max-content; }
  .diff-added { background: rgba(46, 160, 67, 0.22); }
  .diff-removed { background: rgba(248, 81, 73, 0.22); }
  .diff-gap { color: var(--color-font-tertiary); opacity: 0.7; }
  .diff-gutter {
    flex: 0 0 auto;
    min-width: 40px;
    padding-right: var(--spacing-6);
    text-align: right;
    color: var(--color-font-tertiary);
    user-select: none;
    -webkit-user-select: none;
  }
  .diff-text {
    flex: 1 1 auto;
    display: block;
    white-space: pre;
    color: var(--color-font-primary);
    background: transparent;
    padding: 0;
    font: inherit;
  }
  .diff-text :global(.hljs-keyword), .diff-text :global(.hljs-built_in) { color: var(--color-syntax-keyword, #c678dd); }
  .diff-text :global(.hljs-string) { color: var(--color-syntax-string, #98c379); }
  .diff-text :global(.hljs-comment) { color: var(--color-syntax-comment, #5c6370); }
  .diff-text :global(.hljs-title) { color: var(--color-syntax-function, #61afef); }
  .diff-text :global(.hljs-number) { color: var(--color-syntax-number, #d19a66); }
</style>
