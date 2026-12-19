<!--
    Proposal (TASK-3650, owner requirement 19 Dec): an opened chat shows its text at
    once; embed previews may load a few hundred ms later, but nothing pops in and no
    text moves. Where a preview will render, a placeholder with the final card size and
    layout (300x200 desktop, 150x290 mobile; white result-card surface, app icon corner
    top-left, title/subtitle lines beside it, content lines below; owner feedback 19 Dec)
    shows right away with shimmering lines; when the preview is ready it fades in over
    the placeholder in the same space. The loaded code card starts its code under the
    header and fades out at the bottom instead of cutting the last line.
    behaviour='current' shows today's open: the slot is empty, then the card appears
    and pushes the text below it down. behaviour='proposed' shows the placeholder.
    phase='loop' replays the open every few seconds; 'placeholder' and 'loaded' hold
    one state for screenshots. layout='group' is an inline group of three previews.
    Never imported by product code.
-->
<script lang="ts">
    import { onDestroy, onMount } from 'svelte';
    import CodeEmbedPreview from '../../embeds/code/CodeEmbedPreview.svelte';

    type Behaviour = 'current' | 'proposed';
    type Phase = 'loop' | 'placeholder' | 'loaded';

    let {
        behaviour = 'proposed' as Behaviour,
        phase = 'loop' as Phase,
        layout = 'single' as 'single' | 'group',
        isMobile = false,
        loadDelayMs = 700,
    }: { behaviour?: Behaviour; phase?: Phase; layout?: 'single' | 'group'; isMobile?: boolean; loadDelayMs?: number } = $props();

    const files = [
        { id: 'proposal-code-fib', filename: 'fibonacci.py', language: 'python', code: 'def fibonacci(n: int) -> int:\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a\n\nprint(fibonacci(10))' },
        { id: 'proposal-code-prime', filename: 'is_prime.py', language: 'python', code: 'def is_prime(n: int) -> bool:\n    if n < 2:\n        return False\n    return all(n % d for d in range(2, int(n ** 0.5) + 1))' },
        { id: 'proposal-code-words', filename: 'reverse_words.py', language: 'python', code: 'def reverse_words(text: str) -> str:\n    return " ".join(reversed(text.split()))\n\nprint(reverse_words("hello from Berlin"))' },
    ];
    const shown = $derived(layout === 'group' ? files : files.slice(0, 1));
    // Code-line widths of the skeleton; more rows than fit, the bottom fade hides the rest.
    const bodyWidths = [78, 52, 66, 60, 44, 30, 70, 56, 64, 48, 72, 40, 58, 62];

    let loaded = $state(false);
    let timers: ReturnType<typeof setTimeout>[] = [];
    function replay(): void {
        loaded = false;
        timers.push(setTimeout(() => { loaded = true; }, loadDelayMs));
        timers.push(setTimeout(replay, loadDelayMs + 2600));
    }
    onMount(() => {
        if (phase === 'loop') replay();
        else loaded = phase === 'loaded';
    });
    onDestroy(() => { for (const t of timers) clearTimeout(t); });
</script>

<div class="proposal-chat" class:mobile={isMobile} class:proposed={behaviour === 'proposed'} data-testid="proposal-embed-loading" data-behaviour={behaviour} data-loaded={loaded}>
    <div class="bubble">
        <p>Here are three small Python functions. Each one is in its own file, so you can open, copy or run it on its own.</p>
        <div class="slot-row" class:group={layout === 'group'}>
            {#each shown as file (file.id)}
                {#if behaviour === 'proposed'}
                    <div class="slot" data-testid="proposal-embed-slot">
                        <!-- Mirrors the result card: app icon corner top-left, title and subtitle
                             beside it, content lines below; same surface, radius and shadow. -->
                        <div class="placeholder" class:hidden={loaded} data-testid="proposal-embed-placeholder" aria-hidden="true">
                            <span class="skeleton-corner" data-testid="proposal-placeholder-corner"></span>
                            <!-- Rows carry the real text metrics (font size and line height of the
                                 title, subtitle and code), so each skeleton line sits where the real one will. -->
                            <div class="skeleton-header" data-testid="proposal-placeholder-header">
                                <span class="skeleton-text">
                                    <span class="row title-row">&nbsp;<span class="line title" data-testid="proposal-placeholder-title"></span></span>
                                    <span class="row subtitle-row">&nbsp;<span class="line subtitle"></span></span>
                                </span>
                                <span class="skeleton-actions"></span>
                            </div>
                            <div class="skeleton-body" data-testid="proposal-placeholder-body">
                                {#each bodyWidths as w, i (i)}
                                    <span class="row code-row">&nbsp;<span class="line code" style="width: {w}%"></span></span>
                                {/each}
                            </div>
                        </div>
                        <div class="preview" class:visible={loaded}>
                            <CodeEmbedPreview id={file.id} language={file.language} filename={file.filename} lineCount={file.code.split('\n').length}
                                status="finished" codeContent={file.code} {isMobile} onFullscreen={() => {}} />
                        </div>
                    </div>
                {:else if loaded}
                    <div class="current-card" data-testid="proposal-embed-current">
                        <CodeEmbedPreview id={file.id} language={file.language} filename={file.filename} lineCount={file.code.split('\n').length}
                            status="finished" codeContent={file.code} {isMobile} onFullscreen={() => {}} />
                    </div>
                {/if}
            {/each}
        </div>
        <p data-testid="proposal-text-below">Call each function with your own input. Tell me if you want tests for them or a version that runs faster on large numbers.</p>
    </div>
</div>

<style>
    .proposal-chat {
        padding: var(--spacing-8);
        font-size: var(--font-size-p, 16px);
        color: var(--color-font-primary);
    }
    .bubble p { margin: var(--spacing-6) 0; line-height: 1.5; }
    .slot-row { display: flex; gap: var(--spacing-8); }
    .slot-row.group { overflow-x: auto; padding-bottom: var(--spacing-4); }

    /* The slot always has the final card size, so nothing around it moves. */
    .slot {
        position: relative;
        flex: 0 0 auto;
        width: 300px;
        height: 200px;
    }
    .mobile .slot { width: 150px; height: 290px; }

    .placeholder, .preview { position: absolute; inset: 0; }
    /* Same surface as the loaded result card (white; the dark-theme surface in dark mode). */
    .placeholder {
        background-color: var(--color-grey-0);
        border-radius: calc(var(--radius-8) + var(--radius-4)); /* 30px, the card radius */
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.1);
        overflow: hidden;
        transition: opacity 0.25s ease-out;
    }
    .placeholder.hidden { opacity: 0; }
    /* App icon corner: same box as EmbedPreviewCorner (44x44, rounded bottom-right). Static, no shimmer. */
    .skeleton-corner {
        position: absolute;
        top: 0;
        left: 0;
        width: 44px;
        height: 44px;
        border-bottom-right-radius: calc(var(--radius-5) + var(--radius-4)); /* 22px, as the corner */
        background-color: var(--color-grey-25);
    }
    /* Title and subtitle: same grid as the result identity header (52px high, text from
       54px, the 36px action buttons on the right; on narrow cards the actions take their
       own row under the text, as in BasicInfosBar). */
    .placeholder { container-type: inline-size; }
    .skeleton-header {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--spacing-2);
        box-sizing: border-box;
        min-height: 52px;
        padding: var(--spacing-3) var(--spacing-3) var(--spacing-3) 54px;
    }
    .skeleton-text { display: flex; flex-direction: column; gap: var(--spacing-1); min-width: 0; }
    .skeleton-actions { display: block; width: 116px; height: 36px; }
    @container (max-width: 220px) {
        .skeleton-header { grid-template-columns: minmax(0, 1fr); }
        .skeleton-actions { margin-inline-start: -46px; justify-self: end; width: 116px; }
    }
    .row { position: relative; display: block; color: transparent; white-space: nowrap; }
    .row > .line { position: absolute; left: 0; top: 50%; transform: translateY(-50%); }
    .title-row { font-size: var(--font-size-small); font-weight: 700; }
    .subtitle-row { font-size: var(--font-size-xs); }
    .line { display: block; border-radius: var(--radius-full); }
    .line.title { width: 46%; height: 11px; }
    .line.subtitle { width: 32%; height: 9px; }
    .mobile .line.title { width: 80%; }
    .mobile .line.subtitle { width: 60%; }
    /* Code lines: the code preview's left edge, padding, font size and line height. */
    .skeleton-body {
        padding: 0.75rem var(--spacing-10) 0;
        font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', 'Consolas', monospace;
        font-size: 0.75rem;
        line-height: 1.5;
    }
    .line.code { height: 9px; }
    .mobile .skeleton-body { font-size: var(--font-size-tiny); line-height: 1.4; }
    .mobile .line.code { height: 8px; }
    .placeholder::after {
        content: '';
        position: absolute;
        inset: auto 0 0;
        height: 16px;
        background: linear-gradient(transparent, var(--color-grey-0));
    }

    /* Same shimmer as the processing status text in BasicInfosBar, on the lines only. */
    .line {
        background: linear-gradient(90deg, var(--color-grey-25) 0%, var(--color-grey-25) 40%, var(--color-grey-10) 50%, var(--color-grey-25) 60%, var(--color-grey-25) 100%);
        background-size: 200% 100%;
        animation: proposal-shimmer 1.5s infinite linear;
    }
    @keyframes proposal-shimmer {
        0% { background-position: 200% 0; }
        100% { background-position: -200% 0; }
    }

    /* Loaded card fix: code starts right under the header (no centring gap) and runs to
       the bottom edge, where a fade to the card surface replaces the hard cut. */
    .proposed :global([data-testid='embed-preview'] .code-details) { justify-content: flex-start; flex: 1; }
    .proposed :global([data-testid='embed-preview'] .details-section) { position: relative; padding-bottom: 0; }
    .proposed :global([data-testid='embed-preview'] .code-preview-container) { flex: 1 1 auto; }
    .proposed :global([data-testid='embed-preview'] .details-section::after) {
        content: '';
        position: absolute;
        z-index: 1;
        pointer-events: none;
        inset: auto 0 0;
        height: 16px;
        background: linear-gradient(transparent, var(--color-grey-0));
    }

    .preview { opacity: 0; transition: opacity 0.25s ease-out; pointer-events: none; }
    .preview.visible { opacity: 1; pointer-events: auto; }
    .current-card { flex: 0 0 auto; }

    @media (prefers-reduced-motion: reduce) {
        .line { animation: none; }
        .placeholder, .preview { transition: none; }
    }
</style>
