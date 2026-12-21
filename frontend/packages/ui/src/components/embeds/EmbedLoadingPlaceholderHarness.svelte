<!--
    Preview harness for the embed loading placeholder (TASK-3650). An assistant answer
    with a code card slot, opened while the card data loads: the slot gets the real
    placeholder from embedLoadingPlaceholder.ts and the real code card is mounted into
    it after `loadDelayMs`, the way the message renderers do. phase='placeholder' never
    mounts the card; 'loaded' mounts it at once. Preview and test use only.
-->
<script lang="ts">
    import { mount, onDestroy, onMount, unmount } from 'svelte';
    import CodeEmbedPreview from './code/CodeEmbedPreview.svelte';
    import { attachEmbedLoadingPlaceholder } from './embedLoadingPlaceholder';

    let {
        phase = 'loop' as 'loop' | 'placeholder' | 'loaded',
        loadDelayMs = 700,
    }: { phase?: 'loop' | 'placeholder' | 'loaded'; loadDelayMs?: number } = $props();

    const code = 'def fibonacci(n: int) -> int:\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a\n\nprint(fibonacci(10))';

    let slot = $state<HTMLElement | null>(null);
    let loaded = $state(false);
    let card: ReturnType<typeof mount> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    function mountCard(): void {
        if (!slot) return;
        const host = document.createElement('div');
        slot.appendChild(host);
        card = mount(CodeEmbedPreview, {
            target: host,
            props: { id: 'harness-code-fib', language: 'python', filename: 'fibonacci.py', lineCount: 7, status: 'finished', codeContent: code, isMobile: false, onFullscreen: () => {} },
        });
        loaded = true;
    }

    onMount(() => {
        if (!slot) return;
        if (phase === 'loaded') { mountCard(); return; }
        attachEmbedLoadingPlaceholder(slot);
        if (phase === 'loop') timer = setTimeout(mountCard, loadDelayMs);
    });
    onDestroy(() => {
        if (timer) clearTimeout(timer);
        if (card) void unmount(card);
    });
</script>

<div class="harness" data-testid="embed-loading-harness" data-loaded={loaded}>
    <p>Here are three small Python functions. Each one is in its own file, so you can open, copy or run it on its own.</p>
    <div class="slot" bind:this={slot} data-testid="embed-loading-slot"></div>
    <p data-testid="embed-loading-text-below">Call each function with your own input. Tell me if you want tests for them or a version that runs faster on large numbers.</p>
</div>

<style>
    .harness { padding: var(--spacing-8); color: var(--color-font-primary); font-size: var(--font-size-p); }
    .harness p { margin: var(--spacing-6) 0; line-height: 1.5; }
</style>
