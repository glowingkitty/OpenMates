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
    /** Fullscreen: on open, scroll the nearest scrolling ancestor so the first changed block sits at its vertical center. */
    scrollToChange?: boolean;
    /** Card: long lines are cut off at the card edge instead of scrolling. */
    clip?: boolean;
    testId?: string;
  }
  let { lines, language = '', scrollToChange = false, clip = false, testId = 'diff-file-view' }: Props = $props();

  let html = $derived(highlightToLines(lines.map((line) => line.text).join('\n'), language));
  let container: HTMLElement | null = $state(null);

  const isChange = (line: DiffFileLine | undefined) => line?.kind === 'added' || line?.kind === 'removed';

  /** The view itself (overflow: auto) or the nearest ancestor that scrolls vertically. */
  function scrollingAncestor(element: HTMLElement): HTMLElement | null {
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
    }
    return null;
  }

  /** Returns false while layout has not settled yet (no scroller or rows), so the caller tries again next frame. */
  function centerFirstChange(view: HTMLElement): boolean {
    const first = firstChangeIndex(lines);
    if (first < 0) return true;
    let last = first;
    while (isChange(lines[last + 1])) last++;
    const rows = view.querySelectorAll<HTMLElement>('.diff-line');
    const top = rows[first]?.getBoundingClientRect();
    const bottom = rows[last]?.getBoundingClientRect();
    const scroller = scrollingAncestor(view);
    if (!top || !bottom || !scroller) return false;
    // The fullscreen may still be scaling in: convert screen distances to the scroller's own pixels.
    const box = scroller.getBoundingClientRect();
    const scale = box.height > 0 ? scroller.offsetHeight / box.height : 1;
    const blockTop = (top.top - box.top) * scale + scroller.scrollTop;
    const blockHeight = (bottom.bottom - top.top) * scale;
    scroller.scrollTop = Math.max(0, blockTop - (scroller.clientHeight - blockHeight) / 2);
    return true;
  }

  /** Frames to wait for the fullscreen layout before giving up on centering (about half a second). */
  const CENTER_ATTEMPTS = 30;

  $effect(() => {
    if (!scrollToChange || !container) return;
    const view = container;
    void html;
    let attempts = 0;
    let frame = 0;
    const tryCenter = () => {
      if (!centerFirstChange(view) && ++attempts < CENTER_ATTEMPTS) frame = requestAnimationFrame(tryCenter);
    };
    frame = requestAnimationFrame(tryCenter);
    return () => cancelAnimationFrame(frame);
  });
</script>

<div class="diff-lines" class:clip bind:this={container} data-testid={testId}>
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
  .diff-lines.clip { overflow: hidden; }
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
  /* Template substitutions (`${total}`) read as code, not as faint string text, on the green rows. */
  .diff-text :global(.hljs-subst), .diff-text :global(.hljs-template-variable) { color: var(--color-font-primary); }
  .diff-text :global(.hljs-number) { color: var(--color-syntax-number, #d19a66); }
</style>
