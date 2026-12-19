// Large embed previews reserve their last rendered height when a chat is reopened (TASK-3650).
import { describe, expect, it } from 'vitest';
import { MAX_ENTRIES, rememberLargePreviewHeight, rememberedLargePreviewHeight } from '../largePreviewHeights';
import { invalidateWorkspaceCaches } from '../../../services/workspaceCacheLifecycle';

describe('largePreviewHeights', () => {
	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('returns the remembered height only for the same width, and forgets it with the workspace', () => {
		rememberLargePreviewHeight('ref:flight-k8D', 640, 158);
		expect(rememberedLargePreviewHeight('ref:flight-k8D', 0)).toBe(158);
		expect(rememberedLargePreviewHeight('ref:flight-k8D', 641)).toBe(158);
		expect(rememberedLargePreviewHeight('ref:flight-k8D', 360)).toBeNull();
		expect(rememberedLargePreviewHeight('ref:other-x1Y', 640)).toBeNull();
		invalidateWorkspaceCaches();
		expect(rememberedLargePreviewHeight('ref:flight-k8D', 640)).toBeNull();
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('keeps only the newest entries and ignores unmeasured sizes', () => {
		for (let i = 0; i <= MAX_ENTRIES; i++) rememberLargePreviewHeight(`ref:e${i}`, 640, 100 + i);
		expect(rememberedLargePreviewHeight('ref:e0', 640)).toBeNull();
		expect(rememberedLargePreviewHeight(`ref:e${MAX_ENTRIES}`, 640)).toBe(100 + MAX_ENTRIES);
		rememberLargePreviewHeight('ref:zero', 640, 0);
		expect(rememberedLargePreviewHeight('ref:zero', 640)).toBeNull();
	});
});
