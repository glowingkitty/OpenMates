/**
 * The one opened project file of the Projects views (area E). Files open in the existing
 * embed fullscreen renderers (FileFullscreen.svelte), the same leaves the Projects page uses.
 */
import type { EmbedFullscreenDispatchDetail } from '@openmates/ui/src/services/embedFullscreenController';

export const fileOverlay = $state<{ detail: EmbedFullscreenDispatchDetail | null }>({ detail: null });

export function openFile(detail: EmbedFullscreenDispatchDetail): void {
	fileOverlay.detail = detail;
}

export function closeFile(): void {
	fileOverlay.detail = null;
}
