import { describe, expect, it, vi } from 'vitest';
import { authStore } from '../../stores/authState';
import { userProfile } from '../../stores/userProfile';
import {
	beginAuthBootstrapReadiness,
	settleAuthBootstrapReadiness
} from '../../stores/authBootstrapReadiness';
import {
	isLocalCodeDocPreviewRef,
	requestEmbedFromServerOnce,
	resolveEmbed
} from '../embedResolver';

const ws = vi.hoisted(() => ({
	handlers: new Map<string, (payload: Record<string, unknown>) => void>(),
	sendMessage: vi.fn()
}));
const sendMessage = ws.sendMessage;
// Without a known source chat the resolver first sends a source_only request;
// the mock answers like the server (source unknown).
vi.mock('../websocketService', () => ({
	webSocketService: {
		sendMessage: ws.sendMessage,
		on: (type: string, handler: (payload: Record<string, unknown>) => void) =>
			ws.handlers.set(type, handler),
		off: (type: string) => ws.handlers.delete(type),
		addEventListener: () => undefined,
		removeEventListener: () => undefined
	}
}));

describe('editor-only code and document previews', () => {
	// contract-test: supporting surface=gui.web assertions=message-input.embeds.gated-send,drafts.sync.version-authoritative
	it.each([
		'preview:code-code:local-code',
		'preview:code:legacy-local-code',
		'preview:docs-doc:local-document'
	])('never requests %s as a persisted server embed', async (localRef) => {
		expect(isLocalCodeDocPreviewRef(localRef)).toBe(true);
		expect(await resolveEmbed(localRef)).toBeNull();
		expect(await requestEmbedFromServerOnce(localRef, 'editor-preview')).toBe(false);
		expect(sendMessage).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=message-input.embeds.gated-send,drafts.sync.version-authoritative
	it('still requests a canonical persisted embed ID', async () => {
		sendMessage.mockReset().mockImplementation(async (_type: string, payload: Record<string, unknown>) => {
			ws.handlers.get('embed_source')?.({
				embed_id: payload.embed_id,
				request_id: payload.request_id,
				user_id: 'owner-1',
				chat_id: null
			});
		});
		userProfile.update((profile) => ({ ...profile, user_id: 'owner-1' }));
		settleAuthBootstrapReadiness(beginAuthBootstrapReadiness());
		authStore.set({ isAuthenticated: true, isInitialized: true });
		const persistedId = '49c8b203-f752-46c3-af2c-b4f2d08af115';
		expect(isLocalCodeDocPreviewRef(`embed:${persistedId}`)).toBe(false);
		expect(isLocalCodeDocPreviewRef('preview:other:possibly-persisted')).toBe(false);
		expect(await requestEmbedFromServerOnce(`embed:${persistedId}`, 'persisted')).toBe(true);
		expect(sendMessage).toHaveBeenCalledWith(
			'request_embed',
			expect.objectContaining({ embed_id: persistedId })
		);
	});
});
