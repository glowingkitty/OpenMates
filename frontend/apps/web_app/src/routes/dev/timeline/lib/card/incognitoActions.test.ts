import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chat } from '@openmates/ui/src/types/chat';

const h = vi.hoisted(() => ({ deleted: [] as string[], zipped: [] as unknown[][] }));
vi.mock('@openmates/ui/src/services/incognitoChatService', () => ({
	incognitoChatService: {
		deleteChat: async (id: string) => void h.deleted.push(id),
		getMessagesForChat: async (id: string) => [{ message_id: `m-${id}` }]
	}
}));
vi.mock('@openmates/ui/src/services/zipExportService', () => ({
	downloadChatAsZip: async (...args: unknown[]) => void h.zipped.push(args)
}));
const { deleteIncognito, downloadIncognito } = await import('./incognitoActions');
const chat = { chat_id: 'i1', is_incognito: true } as Chat;

describe('actions on an Incognito chat', () => {
	beforeEach(() => {
		h.deleted.length = 0;
		h.zipped.length = 0;
	});

	// contract-test: supporting surface=gui.web assertions=incognito-chats.actions.nothing-kept
	it('deletes it in this tab only', async () => {
		await deleteIncognito(chat);
		expect(h.deleted).toEqual(['i1']);
	});

	// contract-test: supporting surface=gui.web assertions=incognito-chats.actions.nothing-kept
	it('downloads the messages of this tab', async () => {
		await downloadIncognito(chat);
		expect(h.zipped).toEqual([[chat, [{ message_id: 'm-i1' }]]]);
	});
});
