<!-- frontend/packages/ui/src/components/enter_message/PIIHighlightMenu.svelte -->
<!--
    Small menu opened by tapping a highlighted personal-data span in the composer.
    Items: "Keep this" (keep the original in this message only) and
    "Never flag this word" (also remembered on this device).
    Look copied from in_message_previews/PressAndHoldMenu.svelte (owner-approved, 2026-12-16).
    Escape or a tap outside closes it.
-->
<script lang="ts">
    import { onMount } from 'svelte';
    import { text } from '@repo/ui';

    interface Props {
        /** Bounding box of the tapped highlight (viewport coordinates). */
        anchor: { left: number; top: number; width: number };
        onKeep: () => void;
        onNeverFlag: () => void;
        onClose: () => void;
    }

    let { anchor, onKeep, onNeverFlag, onClose }: Props = $props();

    let menuEl = $state<HTMLDivElement | null>(null);
    let menuWidth = $state(0);
    let menuHeight = $state(0);

    // Centered above the highlight; clamped so the menu stays inside the viewport.
    let left = $derived(Math.max(8, Math.min(anchor.left + anchor.width / 2 - menuWidth / 2,
        (typeof window === 'undefined' ? 1024 : window.innerWidth) - menuWidth - 8)));
    let top = $derived(Math.max(8, anchor.top - menuHeight - 10));

    onMount(() => {
        const onPointerDown = (event: PointerEvent) => {
            if (menuEl && event.target instanceof Node && menuEl.contains(event.target)) return;
            onClose();
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
            }
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
        };
    });
</script>

<div
    bind:this={menuEl}
    bind:offsetWidth={menuWidth}
    bind:offsetHeight={menuHeight}
    class="pii-highlight-menu"
    data-testid="pii-highlight-menu"
    data-preserve-composer-focus="true"
    role="menu"
    style:left="{left}px"
    style:top="{top}px"
>
    <button
        type="button"
        class="menu-item"
        role="menuitem"
        onpointerdown={(event) => event.preventDefault()}
        onmousedown={(event) => event.preventDefault()}
        onclick={onKeep}
        data-testid="pii-keep-this"
    >
        <span class="clickable-icon icon_visible"></span>{$text('enter_message.pii.menu_keep_this')}
    </button>
    <button
        type="button"
        class="menu-item"
        role="menuitem"
        onpointerdown={(event) => event.preventDefault()}
        onmousedown={(event) => event.preventDefault()}
        onclick={onNeverFlag}
        data-testid="pii-never-flag"
    >
        <span class="clickable-icon icon_check"></span>{$text('enter_message.pii.menu_never_flag')}
    </button>
</div>

<style>
    .pii-highlight-menu {
        position: fixed;
        z-index: var(--z-index-modal);
        background: var(--color-grey-blue);
        border-radius: var(--radius-5);
        padding: var(--spacing-4);
        box-shadow: var(--shadow-md);
    }

    .menu-item {
        all: unset;
        display: flex;
        align-items: center;
        gap: var(--spacing-4);
        padding: var(--spacing-6) var(--spacing-8);
        border-radius: var(--radius-5);
        cursor: pointer;
        width: 100%;
        box-sizing: border-box;
        color: var(--color-font-primary);
        white-space: nowrap;
    }

    .menu-item:hover,
    .menu-item:focus-visible {
        background-color: var(--color-grey-20);
    }
</style>
