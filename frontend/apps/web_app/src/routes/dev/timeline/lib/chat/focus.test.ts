// contract-test-file: tooling
/** Preventing a focus mode reaches the server, a failure is told, and its note is only sent encrypted. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	send: vi.fn(async (_type: string, _payload: unknown): Promise<void> => undefined),
	key: vi.fn(async (): Promise<Uint8Array | null> => new Uint8Array(32)),
	error: vi.fn(),
	save: vi.fn(async () => undefined),
	update: vi.fn(async () => undefined),
	stopProject: vi.fn(async () => undefined)
}));
vi.mock('@openmates/ui/src/services/db', () => ({
	chatDB: { saveMessage: h.save, getChat: async () => ({ chat_id: 'chat-1', encrypted_active_focus_id: 'x' }), updateChat: h.update }
}));
vi.mock('@openmates/ui/src/services/chatSyncService', () => ({ chatSyncService: new EventTarget() }));
vi.mock('@openmates/ui/src/stores/notificationStore', () => ({ notificationStore: { error: h.error } }));
vi.mock('@openmates/ui/src/services/chatMetadataCache', () => ({ chatMetadataCache: { invalidateChat: vi.fn() } }));
vi.mock('@openmates/ui/src/services/cryptoService', () => ({ encryptWithChatKey: async () => 'sealed' }));
vi.mock('@openmates/ui/src/services/encryption/ChatKeyManager', () => ({ chatKeyManager: { getKey: h.key } }));
vi.mock('@openmates/ui/src/services/projectFocusSendPreflight', () => ({
	deactivateFocusForChat: async (input: { chatId: string; focusId: string; sendCatalogDeactivation: (p: unknown) => Promise<void> }) => {
		await h.stopProject();
		await input.sendCatalogDeactivation({ chat_id: input.chatId, focus_id: input.focusId });
	}
}));
vi.mock('@openmates/ui/src/services/websocketService', () => ({ webSocketService: { sendMessage: h.send } }));
vi.mock('@openmates/ui/src/stores/activeChatFocusStore', () => ({ activeChatFocusStore: { clearActiveFocus: vi.fn() } }));

const { focusPlace, preventFocus, stopFocus } = await import('./focus');
const press = { focusId: 'jobs-career', appId: 'jobs', focusModeName: 'Career', embedId: 'e1', chatId: 'chat-1' };
const sent = (): string[] => h.send.mock.calls.map(([type]) => type);

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('a focus mode', () => {
	it('is prevented on the server, not only on the screen', async () => {
		await preventFocus(press);
		expect(h.send).toHaveBeenCalledWith('focus_mode_rejected', { chat_id: 'chat-1', focus_id: 'jobs-career', embed_id: 'e1' });
		expect(JSON.stringify(h.send.mock.calls)).not.toContain('Rejected Career');
		expect(sent()).toEqual(['focus_mode_rejected', 'chat_system_message_added']);
	});
	it('sends no note without the key of the chat', async () => {
		h.key.mockResolvedValueOnce(null);
		await preventFocus(press);
		expect(sent()).toEqual(['focus_mode_rejected']);
		expect(h.save).not.toHaveBeenCalled();
	});
	it('tells the person when the server was not reached', async () => {
		h.send.mockRejectedValueOnce(new Error('offline'));
		await preventFocus(press);
		expect(h.error).toHaveBeenCalledTimes(1);
		expect(sent()).toEqual(['focus_mode_rejected']);
	});
	it('is stopped on the server first, then on this device', async () => {
		await stopFocus(press);
		expect(sent()).toEqual(['chat_focus_mode_deactivate']);
		expect(h.update).toHaveBeenCalledWith({ chat_id: 'chat-1', encrypted_active_focus_id: null });
	});
	it('stays as it is on this device when stopping failed', async () => {
		h.stopProject.mockRejectedValueOnce(new Error('offline'));
		await stopFocus(press);
		expect(h.update).not.toHaveBeenCalled();
		expect(h.error).toHaveBeenCalledTimes(1);
	});
	it('has its page in the settings of its app or project', () => {
		expect(focusPlace('jobs-career-insights', 'jobs')).toEqual({ settings: 'apps/jobs/focus/career-insights' });
		expect(focusPlace('project-focus:p1:f1', undefined)).toEqual({ projectId: 'p1' });
	});
});
