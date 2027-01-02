// Consent and chat records of the timeline's orchestrator conversation.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Set<(payload: unknown) => void>>(),
  sent: [] as Array<{ type: string; payload: unknown }>,
  failSend: null as Error | null,
  answer: null as unknown,
  connected: true,
  onOpen: new Set<() => void>(),
  chats: [] as unknown[],
  getAllChats: vi.fn(),
  rank: vi.fn(),
}));

vi.mock('../websocketService', () => ({
  isWebSocketConnectionChanged: (error: { code?: string }) => error?.code === 'websocket_connection_changed',
  webSocketService: {
    isConnected: () => mocks.connected,
    addEventListener: (type: string, handler: () => void) => { if (type === 'open') mocks.onOpen.add(handler); },
    removeEventListener: (_type: string, handler: () => void) => mocks.onOpen.delete(handler),
    on: (type: string, handler: (payload: unknown) => void) => {
      mocks.handlers.set(type, (mocks.handlers.get(type) ?? new Set()).add(handler));
    },
    off: (type: string, handler: (payload: unknown) => void) => mocks.handlers.get(type)?.delete(handler),
    sendMessage: async (type: string, payload: unknown) => {
      if (mocks.failSend) throw mocks.failSend;
      mocks.sent.push({ type, payload });
      for (const handler of [...(mocks.handlers.get('orchestrator_consent') ?? [])]) handler(mocks.answer);
    },
  },
}));
vi.mock('../../stores/chatActivityStore', () => ({ runningChatIds: writable(new Set(['busy'])) }));
vi.mock('../db', () => ({ chatDB: { getAllChats: mocks.getAllChats } }));
vi.mock('../chatMetadataCache', () => ({
  chatMetadataCache: { getDecryptedMetadata: async (chat: { chat_id: string }) => ({ title: chat.chat_id, summary: null }) },
}));
vi.mock('../rustCore/crypto/orchestrationOps', () => ({ orchestratorRankChats: mocks.rank }));

import {
  consentedOrchestratorChatId, onOrchestratorConsent, orchestratorRoutingContext, readOrchestratorConsent,
  setOrchestratorConsent,
} from '../orchestratorConversation';

const granted = (chatId = 'conversation') => ({ state: 'granted', orchestrator_chat_id: chatId, decided_at: 5 });

describe('orchestrator conversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.handlers.clear();
    mocks.connected = true;
    mocks.onOpen.clear();
    mocks.sent = [];
    mocks.failSend = null;
    mocks.answer = granted();
    mocks.rank.mockImplementation(async (_message: string, candidates: unknown[]) => candidates);
    mocks.getAllChats.mockResolvedValue([]);
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('does nothing at all for a user who never agreed on this device', async () => {
    expect(await orchestratorRoutingContext('conversation', 'hello')).toEqual({});
    expect(await consentedOrchestratorChatId()).toBeNull();
    expect(mocks.sent).toEqual([]);
    expect(mocks.getAllChats).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('reads the decision once connected when the page opened before the connection', async () => {
    mocks.connected = false;
    const seen: unknown[] = [];
    const stop = onOrchestratorConsent((consent) => seen.push(consent));
    expect(await readOrchestratorConsent()).toBeNull();
    expect(seen).toEqual([]);

    mocks.connected = true;
    for (const open of mocks.onOpen) open();
    expect(mocks.sent).toEqual([{ type: 'orchestrator_consent_get', payload: {} }]);
    // Still not a yes on this device: the server's grant alone unlocks nothing.
    expect(seen).toEqual([{ state: 'unknown', orchestratorChatId: 'conversation', decidedAt: null }]);

    stop();
    expect(mocks.onOpen.size).toBe(0);
    expect(mocks.handlers.get('orchestrator_consent')?.size).toBe(0);
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('reports only real failures when a read after connecting does not go out', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: unknown[] = [];
    const stop = onOrchestratorConsent((consent) => seen.push(consent));
    const open = async () => { for (const ask of mocks.onOpen) ask(); await Promise.resolve(); await Promise.resolve(); };

    mocks.failSend = Object.assign(new Error('replaced'), { code: 'websocket_connection_changed' });
    await open();
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);

    mocks.failSend = new Error('broken');
    await open();
    expect(error).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([]);
    stop();
    error.mockRestore();
    warn.mockRestore();
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('never takes a grant on the server\'s word alone', async () => {
    // The id lets this device open the same conversation; reaching other chats still needs a yes here.
    expect(await readOrchestratorConsent()).toEqual({ state: 'unknown', orchestratorChatId: 'conversation', decidedAt: null });
    expect(await consentedOrchestratorChatId()).toBeNull();
    await setOrchestratorConsent('granted', 'conversation');
    expect((await readOrchestratorConsent())?.state).toBe('granted');
    expect(await consentedOrchestratorChatId()).toBe('conversation');
    mocks.answer = granted('another-chat');
    expect(await consentedOrchestratorChatId()).toBeNull();
    mocks.answer = { state: 'declined', orchestrator_chat_id: 'conversation', decided_at: 6 };
    expect(await consentedOrchestratorChatId()).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('does not show or remember a decision the server did not store', async () => {
    mocks.answer = { state: 'unavailable', orchestrator_chat_id: null, decided_at: null };
    expect(await setOrchestratorConsent('granted', 'conversation')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('tells an open page that an earlier yes no longer counts when the server cannot say', () => {
    localStorage.setItem('openmates_orchestrator_consent_chat', 'conversation');
    const seen: unknown[] = [];
    const stop = onOrchestratorConsent((consent) => seen.push(consent));
    const tell = (payload: unknown) => {
      for (const handler of [...(mocks.handlers.get('orchestrator_consent') ?? [])]) handler(payload);
    };
    tell(granted());
    tell({ state: 'unavailable', orchestrator_chat_id: null, decided_at: null });
    expect(seen).toEqual([{ state: 'granted', orchestratorChatId: 'conversation', decidedAt: 5 }, null]);
    stop();
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('keeps a stored yes when the answer to a read arrives first', async () => {
    mocks.answer = { state: 'unknown', orchestrator_chat_id: null, decided_at: null };
    const storing = setOrchestratorConsent('granted', 'conversation');
    const tell = (payload: unknown) => {
      for (const handler of [...(mocks.handlers.get('orchestrator_consent') ?? [])]) handler(payload);
    };
    tell({ state: 'declined', orchestrator_chat_id: 'conversation', decided_at: 4 });
    expect(localStorage.length).toBe(0);
    tell(granted());
    expect((await storing)?.state).toBe('granted');
    mocks.answer = granted();
    expect(await consentedOrchestratorChatId()).toBe('conversation');
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('takes no other decision for its own and gives up after the time limit', async () => {
    vi.useFakeTimers();
    try {
      mocks.answer = granted('another-chat');
      const storing = setOrchestratorConsent('granted', 'conversation');
      await vi.advanceTimersByTimeAsync(5000);
      expect(await storing).toBeNull();
      expect(localStorage.length).toBe(0);
      expect(mocks.handlers.get('orchestrator_consent')?.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery,conversation-routing.cards.chosen-on-device
  it('names personal visible chats in the consented conversation only', async () => {
    await setOrchestratorConsent('granted', 'conversation');
    mocks.getAllChats.mockResolvedValue([
      { chat_id: 'conversation' }, { chat_id: 'busy' }, { chat_id: 'calm' },
      { chat_id: 'hidden', is_hidden: true }, { chat_id: 'locked', is_hidden_candidate: true },
      { chat_id: 'private', is_incognito: true },
    ]);
    expect(await orchestratorRoutingContext('ordinary', 'hello')).toEqual({});
    const { orchestrator_chat_records: records } = await orchestratorRoutingContext('conversation', 'hello');
    expect(records?.map(({ chat_id, state }) => [chat_id, state])).toEqual([['busy', 'running'], ['calm', 'done']]);
    expect(mocks.getAllChats).toHaveBeenCalledWith(undefined, { teamId: null, rootsOnly: true });
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery,conversation-routing.cards.chosen-on-device
  it('names no chat from the next message on once the yes is gone', async () => {
    mocks.getAllChats.mockResolvedValue([{ chat_id: 'calm' }]);
    for (const gone of [
      { state: 'declined', orchestrator_chat_id: 'conversation', decided_at: 6 },
      { state: 'unknown', orchestrator_chat_id: null, decided_at: null },
      { state: 'unavailable', orchestrator_chat_id: null, decided_at: null },
      granted('another-chat'),
    ]) {
      mocks.answer = granted();
      await setOrchestratorConsent('granted', 'conversation');
      expect((await orchestratorRoutingContext('conversation', 'hello')).orchestrator_chat_records).toHaveLength(1);
      mocks.getAllChats.mockClear();
      mocks.answer = gone;
      expect(await orchestratorRoutingContext('conversation', 'hello')).toEqual({});
      expect(mocks.getAllChats).not.toHaveBeenCalled();
    }
  });

  // contract-test: supporting surface=gui.web assertions=chat-awareness.consent.no-implicit-discovery
  it('forgets the yes on this device even when the server cannot be reached', async () => {
    await setOrchestratorConsent('granted', 'conversation');
    mocks.connected = false;
    expect(await setOrchestratorConsent('declined', 'conversation')).toBeNull();
    mocks.connected = true;
    mocks.sent = [];
    expect(await orchestratorRoutingContext('conversation', 'hello')).toEqual({});
    expect(mocks.sent).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=conversation-routing.cards.chosen-on-device,conversation-routing.privacy.question
  it('neither sends nor logs what the person said, also when choosing fails', async () => {
    await setOrchestratorConsent('granted', 'conversation');
    mocks.getAllChats.mockResolvedValue([{ chat_id: 'calm' }]);
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const)
      .map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    await orchestratorRoutingContext('conversation', 'Call Ann Miller');
    expect(mocks.rank).toHaveBeenCalledWith('Call Ann Miller', expect.anything());
    mocks.rank.mockRejectedValueOnce(new Error('cannot rank: Call Ann Miller'));
    expect(await orchestratorRoutingContext('conversation', 'Call Ann Miller')).toEqual({});
    const logged = logs.flatMap((log) => log.mock.calls).flat()
      .map((entry) => entry instanceof Error ? `${entry.message} ${entry.stack}` : JSON.stringify(entry)).join(' ');
    for (const log of logs) log.mockRestore();
    expect(logged).toContain('Chat records unavailable');
    expect(logged).not.toContain('Ann');
    expect(JSON.stringify(mocks.sent)).not.toContain('Ann');
  });
});
