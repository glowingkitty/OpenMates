/**
 * Remembers the rendered height of large embed previews (EmbedPreviewLarge) across chat views.
 *
 * Before its card has rendered, a large preview reserves a generic height (215 px, or 365 px
 * when wide), while the real card is often shorter or taller. When a cached chat is reopened,
 * its text shows in the first frame and the card resolves a few frames later, so the change from
 * the reserved to the real height moved text already on screen (TASK-3650). Reopening a chat now
 * reserves the height the same preview had last time at the same width, so nothing moves.
 *
 * Only heights and widths are kept (no content), bounded to MAX_ENTRIES (newest kept), and
 * cleared with the other workspace caches.
 */
import { registerWorkspaceCacheClear } from '../../services/workspaceCacheLifecycle';

export const MAX_ENTRIES = 500;
/** Widths closer than this count as the same layout. */
const WIDTH_TOLERANCE_PX = 2;

const heights = new Map<string, { width: number; height: number }>();
registerWorkspaceCacheClear(() => heights.clear());

/** Records the rendered height of the preview `key` at container `width`. */
export function rememberLargePreviewHeight(key: string, width: number, height: number): void {
	if (!key || width <= 0 || height <= 0) return;
	heights.delete(key);
	heights.set(key, { width, height });
	while (heights.size > MAX_ENTRIES) heights.delete(heights.keys().next().value as string);
}

/**
 * The remembered height for `key`, if it was measured at this `width`. A width of 0 (not yet
 * measured) accepts the remembered layout; it is checked again once the width is known.
 */
export function rememberedLargePreviewHeight(key: string, width: number): number | null {
	const entry = heights.get(key);
	if (!entry) return null;
	if (width > 0 && Math.abs(entry.width - width) > WIDTH_TOLERANCE_PX) return null;
	return entry.height;
}
