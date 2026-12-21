<!--
    Loading placeholder of an embed preview card (TASK-3650; approved by the owner on
    /dev/preview/compare/embed-loading-placeholder, 19 Dec). It holds the final card size
    (the fixed 300x200 result card, the same on every viewport) where a preview will
    render, so an opened chat shows its text at once and nothing moves when the preview
    arrives. It mirrors the result card: white surface (dark surface in dark mode), app
    icon corner top-left, title and subtitle lines beside it, content lines below, with
    the shimmer on the lines only. Attached and removed by embedLoadingPlaceholder.ts;
    the real card fades in as this placeholder fades out over it.
-->
<script lang="ts">
    const bodyWidths = [78, 52, 66, 60, 44, 30, 70, 56];
</script>

<div class="embed-loading-placeholder" data-testid="embed-loading-placeholder" aria-hidden="true">
    <span class="corner" data-testid="embed-loading-placeholder-corner"></span>
    <!-- Rows carry the real text metrics (title, subtitle, content) so each line sits
         where the card's own text will. -->
    <div class="header">
        <span class="text">
            <span class="row title-row">&nbsp;<span class="line title" data-testid="embed-loading-placeholder-title"></span></span>
            <span class="row subtitle-row">&nbsp;<span class="line subtitle"></span></span>
        </span>
        <span class="actions"></span>
    </div>
    <div class="body">
        {#each bodyWidths as width, index (index)}
            <span class="row body-row">&nbsp;<span class="line code" style="width: {width}%"></span></span>
        {/each}
    </div>
</div>

<style>
    .embed-loading-placeholder {
        position: relative;
        box-sizing: border-box;
        width: 300px;
        height: 200px;
        border-radius: calc(var(--radius-8) + var(--radius-4)); /* 30px, the card radius */
        background-color: var(--color-grey-0);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.1);
        overflow: hidden;
    }
    /* App icon corner: the EmbedPreviewCorner box. Static, no shimmer. */
    .corner {
        position: absolute;
        top: 0;
        left: 0;
        width: 44px;
        height: 44px;
        border-bottom-right-radius: calc(var(--radius-5) + var(--radius-4)); /* 22px */
        background-color: var(--color-grey-25);
    }
    /* The result identity header (BasicInfosBar): text beside the corner, actions on the right. */
    .header {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--spacing-2);
        box-sizing: border-box;
        min-height: 52px;
        padding: var(--spacing-3) var(--spacing-3) var(--spacing-3) 54px;
    }
    .text { display: flex; flex-direction: column; gap: var(--spacing-1); min-width: 0; }
    .actions { display: block; width: 116px; height: 36px; }
    .row { position: relative; display: block; color: transparent; white-space: nowrap; }
    .row > .line { position: absolute; left: 0; top: 50%; transform: translateY(-50%); }
    .title-row { font-size: var(--font-size-small); font-weight: 700; }
    .subtitle-row { font-size: var(--font-size-xs); }
    .body {
        padding: 0.75rem var(--spacing-10) 0;
        font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', 'Consolas', monospace;
        font-size: var(--font-size-xxs); /* 0.75rem, the code card size */
        line-height: 1.5;
    }
    .line {
        display: block;
        border-radius: var(--radius-full);
        background: linear-gradient(90deg, var(--color-grey-25) 0%, var(--color-grey-25) 40%, var(--color-grey-10) 50%, var(--color-grey-25) 60%, var(--color-grey-25) 100%);
        background-size: 200% 100%;
        animation: embed-loading-shimmer 1.5s infinite linear;
    }
    .line.title { width: 46%; height: 11px; }
    .line.subtitle { width: 32%; height: 9px; }
    .line.code { height: 9px; }
    .embed-loading-placeholder::after {
        content: '';
        position: absolute;
        inset: auto 0 0;
        height: 16px;
        background: linear-gradient(transparent, var(--color-grey-0));
    }
    @keyframes embed-loading-shimmer {
        0% { background-position: 200% 0; }
        100% { background-position: -200% 0; }
    }
    @media (prefers-reduced-motion: reduce) {
        .line { animation: none; }
    }
</style>
