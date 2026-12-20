// A code group's frame and card placeholders exist before any awaited lookup (TASK-3650).
import { describe, expect, it } from 'vitest';
import type { EmbedNodeAttributes } from '../../../../../message_parsing/types';
import { buildCodeGroupShell, takePendingCodeGroupShell } from '../codeGroupShell';

const item = (id: string): EmbedNodeAttributes => ({ id, type: 'code-code', status: 'finished' }) as EmbedNodeAttributes;
const noDownload = async () => undefined;

describe('code group frame', () => {
	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('puts a placeholder in every card slot as soon as it is built', () => {
		const content = document.createElement('div');
		buildCodeGroupShell({ baseType: 'code-code', groupDisplayName: '2 files', items: [item('a'), item('b')], content, onDownload: noDownload, pending: true });
		const slots = content.querySelectorAll('.embed-group-item');
		expect(slots).toHaveLength(2);
		for (const slot of Array.from(slots)) {
			expect(slot.querySelector('[data-embed-loading-placeholder-host]')).not.toBeNull();
		}
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('hands the pending frame back once when the files still match, and drops a stale one', () => {
		const content = document.createElement('div');
		buildCodeGroupShell({ baseType: 'code-code', groupDisplayName: '2 files', items: [item('a'), item('b')], content, onDownload: noDownload, pending: true });
		const taken = takePendingCodeGroupShell(content, 'code-code', [item('a'), item('b')]);
		expect(taken?.itemWrappers.map((entry) => entry.item.id)).toEqual(['a', 'b']);
		expect(takePendingCodeGroupShell(content, 'code-code', [item('a'), item('b')])).toBeNull();

		const stale = document.createElement('div');
		buildCodeGroupShell({ baseType: 'code-code', groupDisplayName: '2 files', items: [item('a'), item('b')], content: stale, onDownload: noDownload, pending: true });
		expect(takePendingCodeGroupShell(stale, 'code-code', [item('b'), item('c')])).toBeNull();
		expect(stale.childElementCount).toBe(0);
	});
});
