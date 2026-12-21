/**
 * Keeps a card-sized loading placeholder in an embed preview slot until the real preview
 * has mounted (TASK-3650, owner-approved 19 Dec).
 *
 * The placeholder holds the final card size in the text flow, so text around an embed
 * never moves when the preview arrives. When a renderer mounts its card into the slot,
 * the placeholder leaves the flow (absolute, over the card) and fades out, so the card
 * appears in the same space. Renderers that clear their slot while they wait for data
 * (decryption retry, embed not yet stored) get the placeholder back instead of an
 * empty gap.
 *
 * Only slots that will hold the fixed 300x200 result card use it; its size is the same
 * on every viewport.
 */
import { mount, unmount } from 'svelte';
import EmbedLoadingPlaceholder from './EmbedLoadingPlaceholder.svelte';
import { onEmbedCleanup } from '../enter_message/extensions/embed_renderers/mountedEmbedLifecycle';

const HOST_ATTRIBUTE = 'data-embed-loading-placeholder-host';
const FADE_MS = 250;
/** A card that arrives this soon (cached chats) replaces the placeholder at once: fading a
 * placeholder nobody has really seen yet would only flash it. */
const INSTANT_MS = 150;

/** Embed node types whose message preview is the fixed result card. */
export const CARD_EMBED_TYPES: ReadonlySet<string> = new Set([
    'app-skill-use',
    'code-code',
    'web-website',
    'videos-video',
    'image',
    'pdf',
    'maps',
    'recording',
]);

function isPlaceholderHost(node: Node): boolean {
    return node instanceof HTMLElement && node.hasAttribute(HOST_ATTRIBUTE);
}

/** True once the slot holds rendered content other than the placeholder. */
function hasRenderedContent(slot: HTMLElement): boolean {
    for (const child of Array.from(slot.children)) {
        if (!isPlaceholderHost(child)) return true;
    }
    return false;
}

function prefersReducedMotion(): boolean {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Puts the placeholder into `slot` and removes it once the slot holds a rendered preview.
 * Returns a function that removes it at once (for teardown or an error state).
 */
export function attachEmbedLoadingPlaceholder(slot: HTMLElement): () => void {
    if (hasRenderedContent(slot)) return () => {};

    const host = document.createElement('div');
    host.setAttribute(HOST_ATTRIBUTE, '');
    host.dataset.testid = 'embed-loading-placeholder-host';
    host.style.width = '300px';
    host.style.height = '200px';
    host.style.transition = `opacity ${FADE_MS}ms ease-out`;
    const component = mount(EmbedLoadingPlaceholder, { target: host });
    slot.prepend(host);

    const attachedAt = performance.now();
    let finished = false;
    let fadeTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => settle());

    function remove(): void {
        if (fadeTimer) clearTimeout(fadeTimer);
        fadeTimer = null;
        void unmount(component);
        host.remove();
    }

    function finish(fade: boolean): void {
        if (finished) return;
        finished = true;
        observer.disconnect();
        if (!fade || !host.isConnected || prefersReducedMotion() || performance.now() - attachedAt < INSTANT_MS) {
            remove();
            return;
        }
        // Leave the flow over the card that just mounted, then fade out.
        // An unpositioned slot (static, or unset where styles are not computed) anchors the overlay.
        const position = getComputedStyle(slot).position;
        if (!position || position === 'static') slot.style.position = 'relative';
        host.style.position = 'absolute';
        host.style.top = '0';
        host.style.left = '0';
        host.style.pointerEvents = 'none';
        host.style.zIndex = '1';
        requestAnimationFrame(() => { host.style.opacity = '0'; });
        fadeTimer = setTimeout(remove, FADE_MS + 50);
    }

    function settle(): void {
        if (finished) return;
        if (hasRenderedContent(slot)) {
            if (host.parentNode !== slot) slot.prepend(host);
            finish(true);
            return;
        }
        // A detached slot can still contain its placeholder. Moving an existing
        // child would retrigger this observer and starve the render.
        if (host.parentNode !== slot) slot.prepend(host);
    }

    observer.observe(slot, { childList: true });
    // A slot torn down with its message or group releases the placeholder with it.
    onEmbedCleanup(slot, () => finish(false));
    return () => finish(false);
}
