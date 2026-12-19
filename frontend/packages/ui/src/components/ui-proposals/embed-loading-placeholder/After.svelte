<!--
    Proposal (TASK-3650, owner requirement 19 Dec): an opened chat shows its text at
    once; embed previews may load a few hundred ms later, but nothing pops in and no
    text moves. Where a preview will render, a placeholder of the final card size
    (300x200 desktop, 150x290 mobile, same radius, colour and shadow as
    UnifiedEmbedPreview) shows right away with shimmering skeleton lines (the
    BasicInfosBar shimmer); when the preview is ready it fades in over the placeholder
    in the same space.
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

<div class="proposal-chat" class:mobile={isMobile} data-testid="proposal-embed-loading" data-behaviour={behaviour} data-loaded={loaded}>
    <div class="bubble">
        <p>Here are three small Python functions. Each one is in its own file, so you can open, copy or run it on its own.</p>
        <div class="slot-row" class:group={layout === 'group'}>
            {#each shown as file (file.id)}
                {#if behaviour === 'proposed'}
                    <div class="slot" data-testid="proposal-embed-slot">
                        <div class="placeholder" class:hidden={loaded} data-testid="proposal-embed-placeholder" aria-hidden="true">
                            <div class="skeleton-body">
                                <span class="line" style="width: 72%"></span>
                                <span class="line" style="width: 90%"></span>
                                <span class="line" style="width: 58%"></span>
                                <span class="line" style="width: 80%"></span>
                            </div>
                            <div class="skeleton-bar">
                                <span class="skeleton-icon"></span>
                                <span class="bar-lines">
                                    <span class="line" style="width: 70%"></span>
                                    <span class="line short" style="width: 45%"></span>
                                </span>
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
    .placeholder {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        background-color: var(--color-grey-25);
        border-radius: calc(var(--radius-8) + var(--radius-4)); /* 30px, the card radius */
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.1);
        overflow: hidden;
        transition: opacity 0.25s ease-out;
    }
    .placeholder.hidden { opacity: 0; }
    .skeleton-body { display: flex; flex-direction: column; gap: 12px; padding: 24px 24px 0; }
    .skeleton-bar {
        display: flex;
        align-items: center;
        gap: var(--spacing-5);
        height: 61px;
        background-color: var(--color-grey-30);
        border-radius: calc(var(--radius-8) + var(--radius-4)); /* 30px, the card radius */
        padding-left: 20px;
    }
    .mobile .skeleton-bar { height: 80px; flex-direction: column; align-items: stretch; justify-content: center; gap: var(--spacing-3); padding: 0 24px; }
    .mobile .skeleton-icon { width: 26px; height: 26px; }
    .mobile .bar-lines { flex: 0 0 auto; }
    .skeleton-icon { width: 34px; height: 34px; border-radius: var(--radius-full); flex: 0 0 auto; }
    .bar-lines { display: flex; flex-direction: column; gap: 8px; flex: 1; }
    .line { display: block; height: 10px; border-radius: var(--radius-full); }
    .line.short { height: 8px; }

    /* Same shimmer as the processing status text in BasicInfosBar. */
    .line, .skeleton-icon {
        background: linear-gradient(90deg, var(--color-grey-40) 0%, var(--color-grey-40) 40%, var(--color-grey-20) 50%, var(--color-grey-40) 60%, var(--color-grey-40) 100%);
        background-size: 200% 100%;
        animation: proposal-shimmer 1.5s infinite linear;
    }
    @keyframes proposal-shimmer {
        0% { background-position: 200% 0; }
        100% { background-position: -200% 0; }
    }

    .preview { opacity: 0; transition: opacity 0.25s ease-out; pointer-events: none; }
    .preview.visible { opacity: 1; pointer-events: auto; }
    .current-card { flex: 0 0 auto; }

    @media (prefers-reduced-motion: reduce) {
        .line, .skeleton-icon { animation: none; }
        .placeholder, .preview { transition: none; }
    }
</style>
