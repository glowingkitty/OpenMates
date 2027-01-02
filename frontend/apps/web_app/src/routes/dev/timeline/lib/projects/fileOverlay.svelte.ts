/**
 * The one opened project file of the Projects views (area E). Files open in the existing
 * embed fullscreen renderers (FileFullscreen.svelte), the same leaves the Projects page uses.
 * A file is shown only once its full view is really there: a type without one, or a view that does
 * not load, gives the same short notice as in a chat and never an empty screen.
 */
import type { Component } from 'svelte';
import { normalizeEmbedType } from '@openmates/ui/src/data/embedRegistry.generated';
import type { EmbedFullscreenDispatchDetail } from '@openmates/ui/src/services/embedFullscreenController';
import {
	hasFullscreenComponent,
	loadFullscreenComponent,
	resolveRegistryKey
} from '@openmates/ui/src/services/embedFullscreenResolver';
import { S } from '../card/strings';
import { showToast } from '../input/inputState.svelte';

interface OpenedFile {
	detail: EmbedFullscreenDispatchDetail;
	content: Record<string, unknown>;
	View: Component<Record<string, unknown>>;
}

export const fileOverlay = $state<{ file: OpenedFile | null }>({ file: null });

/** Counts taps and closings: only the newest one may open a view. */
let asked = 0;

/** Kinds of files whose view is already in this page. */
const loaded = new Set<string>();

/**
 * Safari remembers a script that failed to load until the page is reloaded, so a view asked for
 * without a connection would stay shut afterwards. Therefore the server is asked first. The Apple
 * app keeps its scripts on the device (its service worker answers), there nothing is asked.
 */
async function canLoad(key: string): Promise<boolean> {
	if (loaded.has(key) || navigator.serviceWorker?.controller) return true;
	try {
		await fetch('/_app/version.json', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
		return true;
	} catch (error) {
		console.warn('[timeline/projects] no connection, the full view of a file is not loaded', error);
		return false;
	}
}

export async function openFile(detail: EmbedFullscreenDispatchDetail): Promise<void> {
	const mine = ++asked;
	const content = (detail.decodedContent && typeof detail.decodedContent === 'object' ? detail.decodedContent : {}) as Record<string, unknown>;
	const key = resolveRegistryKey(normalizeEmbedType(detail.embedType || ''), content);
	if (!key || !hasFullscreenComponent(key)) return showToast(S.noFullView);
	try {
		const View = (await canLoad(key)) ? await loadFullscreenComponent(key) : null;
		if (View) loaded.add(key);
		if (mine !== asked) return;
		if (View) fileOverlay.file = { detail, content, View: View as OpenedFile['View'] };
		else showToast(S.openFailed, true);
	} catch (error) {
		console.error('[timeline/projects] the full view of a file did not load', error);
		if (mine === asked) showToast(S.openFailed, true);
	}
}

export function closeFile(): void {
	asked += 1;
	fileOverlay.file = null;
}
