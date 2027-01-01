import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/api', () => ({ getApiUrl: () => 'https://api.dev.openmates.org', getApiEndpoint: (path: string) => path }));
vi.mock('../../utils/cookies', () => ({ getWebSocketToken: () => 'test-ws-token' }));
vi.mock('../../utils/sessionId', () => ({ getSessionId: () => 'test-session' }));
vi.mock('../anonymousChatIdentity', () => ({ getAnonymousClientId: () => 'guest' }));

import {
  CLOUD_TRANSCRIPTION_KEY,
  installNativeSpeech,
  onDeviceTranscriptionActive,
  onDeviceTranscriptionPending,
  resetNativeSpeechForTests,
  speechVocabulary,
} from '../nativeSpeech';
import { startAudioRealtimeTranscription } from '../audioRealtimeTranscription';
import { chooseCallSpeechRecognizer } from '../callSpeechRecognition';
import { VoiceCallDeviceTranscriber, type DeviceTranscriptMessage } from '../voiceCallDeviceTranscription';

type Message = Record<string, unknown> & { type: string };

class FakeAudioContext {
  state = 'running';
  destination = {};
  processor = { onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null, connect: vi.fn(), disconnect: vi.fn() };
  source = { connect: vi.fn(), disconnect: vi.fn() };
  gain = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
  createMediaStreamSource() { return this.source; }
  createScriptProcessor() { return this.processor; }
  createGain() { return this.gain; }
  close = vi.fn(async () => undefined);
  resume = vi.fn(async () => undefined);
  speak() {
    this.processor.onaudioprocess?.({
      inputBuffer: { sampleRate: 16_000, getChannelData: () => new Float32Array(320).fill(0.1) },
    } as unknown as AudioProcessingEvent);
  }
}

/** The app side of the bridge: records messages, answers like the Swift bridge. */
function installFakeApp(state = 'ready', refuse: string[] = []) {
  const posted: Message[] = [];
  let sessions = 0;
  const postMessage = vi.fn(async (message: Message) => {
    posted.push(message);
    if (refuse.includes(message.type)) throw new Error('unknown-session');
    switch (message.type) {
      case 'speech.status': return { state };
      case 'speech.start': sessions += 1; return { session_id: `s${sessions}` };
      case 'speech.finish': return { text: 'Book a table for two.' };
      default: return {};
    }
  });
  Object.assign(window, {
    __openmatesNativeShell: { platform: 'ios', bridgeVersion: 1 },
    webkit: { messageHandlers: { openmatesNative: { postMessage } } },
  });
  const push = (message: Record<string, unknown>) => window.__openmatesNativeSpeech?.(message as never);
  return { posted, push };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('on-device speech in the Apple app', () => {
  let context: FakeAudioContext;
  const sockets: unknown[] = [];

  const serverSockets: FakeSocket[] = [];
  class FakeSocket {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 1;
    sent: Array<Record<string, unknown>> = [];
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(readonly url: string) { sockets.push(url); serverSockets.push(this); }
    send(frame: string) { this.sent.push(JSON.parse(frame)); }
    close() { this.readyState = 3; }
    receive(message: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(message) }); }
  }

  beforeEach(() => {
    resetNativeSpeechForTests();
    localStorage.clear();
    context = new FakeAudioContext();
    vi.stubGlobal('AudioContext', class { constructor() { return context; } });
    vi.stubGlobal('WebSocket', FakeSocket);
    sockets.length = 0;
    serverSockets.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.__openmatesNativeShell;
    delete window.webkit;
    delete window.__openmatesNativeSpeech;
  });

  // contract-test: direct surface=gui.web assertions=apple-on-device-speech.default-on-device,apple-on-device-speech.cloud-fallback
  it('is the default once the model is ready, and Cloud transcription opts out', async () => {
    installFakeApp('ready');
    installNativeSpeech();
    await flush();
    expect(onDeviceTranscriptionActive()).toBe(true);
    localStorage.setItem(CLOUD_TRANSCRIPTION_KEY, 'on');
    expect(onDeviceTranscriptionActive()).toBe(false);
  });

  // contract-test: direct surface=gui.web assertions=apple-on-device-speech.cloud-fallback
  it('uses the server while the model downloads and follows pushed status', async () => {
    const app = installFakeApp('downloading');
    installNativeSpeech();
    await flush();
    expect(onDeviceTranscriptionActive()).toBe(false);
    expect(onDeviceTranscriptionPending()).toBe(true);
    app.push({ kind: 'status', status: { state: 'ready' } });
    expect(onDeviceTranscriptionActive()).toBe(true);
    app.push({ kind: 'status', status: { state: 'unsupported_language' } });
    expect(onDeviceTranscriptionActive()).toBe(false);
    expect(onDeviceTranscriptionPending()).toBe(false);
  });

  // contract-test: direct surface=gui.web assertions=apple-on-device-speech.default-on-device
  it('dictation sends audio only to the app and never opens a server socket', async () => {
    const app = installFakeApp('ready');
    installNativeSpeech();
    await flush();
    const live: string[] = [];
    const handle = startAudioRealtimeTranscription({} as MediaStream, { onTranscript: (text) => live.push(text) });
    context.speak();
    await flush();
    context.speak();
    app.push({ kind: 'update', session_id: 's1', committed: 'Book a', tentative: 'tab', final: false });
    handle.finish();
    const result = await handle.correction;
    expect(sockets).toEqual([]);
    expect(live).toContain('Book a tab');
    expect(result).toMatchObject({ transcript: 'Book a table for two.', useCorrected: false, correctionSkipped: true });
    const types = app.posted.map((message) => message.type);
    expect(types.filter((type) => type === 'speech.append').length).toBe(2);
    expect(types[types.length - 1]).toBe('speech.finish');
    expect(app.posted.find((message) => message.type === 'speech.start')).toMatchObject({ purpose: 'dictation' });
  });

  // contract-test: direct surface=gui.web assertions=video-call.audio.on-device-transcription,apple-on-device-speech.default-on-device
  it('a call turn sends text updates and one final per utterance, never audio', async () => {
    const app = installFakeApp('ready');
    installNativeSpeech();
    await flush();
    const sent: DeviceTranscriptMessage[] = [];
    const transcriber = new VoiceCallDeviceTranscriber(chooseCallSpeechRecognizer()!, (message) => { sent.push(message); return true; },
      () => ['Kessler Lab'], (error) => { throw error; });
    transcriber.audio('AAAA');
    await flush();
    app.push({ kind: 'update', session_id: 's1', committed: 'Book', tentative: 'a tab', final: false });
    app.push({ kind: 'update', session_id: 's1', committed: 'Book', tentative: 'a tab', final: false });
    transcriber.end();
    await flush();
    await flush();
    expect(sent).toEqual([
      { type: 'device_transcript', utterance_id: expect.any(String), text: 'Book a tab', committed: 'Book', final: false },
      { type: 'device_transcript', utterance_id: sent[0].utterance_id, text: 'Book a table for two.',
        committed: 'Book a table for two.', final: true },
    ]);
    expect(app.posted.find((message) => message.type === 'speech.start'))
      .toMatchObject({ purpose: 'call', vocabulary: ['Kessler Lab'] });
    transcriber.audio('BBBB');
    await flush();
    transcriber.cancel();
    expect(app.posted[app.posted.length - 1]).toMatchObject({ type: 'speech.cancel', session_id: 's2' });
  });

  // contract-test: direct surface=gui.web assertions=apple-on-device-speech.vocabulary-hints
  it('bounds and de-duplicates recognition hints', () => {
    expect(speechVocabulary([' Orbitex ', 'orbitex', '', 'x'.repeat(65), 'Kessler  Lab'])).toEqual(['Orbitex', 'Kessler Lab']);
    expect(speechVocabulary(Array.from({ length: 150 }, (_, index) => `term${index}`))).toHaveLength(100);
  });
  // contract-test: direct surface=gui.web assertions=apple-on-device-speech.cloud-fallback
  it('continues a dictation on the server with the recorded audio when the app refuses audio', async () => {
    const app = installFakeApp('ready', ['speech.append']);
    installNativeSpeech();
    await flush();
    const handle = startAudioRealtimeTranscription({} as MediaStream, {});
    context.speak();
    await flush();
    context.speak();
    handle.setChatId('chat-1');
    handle.finish();
    await vi.waitFor(() => expect(serverSockets).toHaveLength(1));
    // The next recordings skip the phone until it is healthy again.
    expect(onDeviceTranscriptionActive()).toBe(false);
    expect(app.posted.some((message) => message.type === 'speech.cancel')).toBe(true);
    const socket = serverSockets[0];
    socket.receive({ type: 'session.ready' });
    expect(socket.sent.map((frame) => frame.type)).toEqual(['input_audio.append', 'input_audio.append', 'session.metadata', 'input_audio.end']);
    socket.receive({ type: 'transcription.done', transcript: 'Book a table for two.' });
    socket.receive({ type: 'correction.skipped' });
    await expect(handle.correction).resolves.toMatchObject({ transcript: 'Book a table for two.', correctionSkipped: true });
  });

  // contract-test: direct surface=gui.web assertions=apple-on-device-speech.cloud-fallback
  it('uses the server for a dictation when the app cannot start a session', async () => {
    installFakeApp('ready', ['speech.start']);
    installNativeSpeech();
    await flush();
    const handle = startAudioRealtimeTranscription({} as MediaStream, {});
    await vi.waitFor(() => expect(serverSockets).toHaveLength(1));
    context.speak();
    handle.finish();
    serverSockets[0].receive({ type: 'session.ready' });
    expect(serverSockets[0].sent.map((frame) => frame.type)).toEqual(['input_audio.append', 'input_audio.end']);
    serverSockets[0].receive({ type: 'transcription.done', transcript: 'Hello' });
    await expect(handle.transcription).resolves.toMatchObject({ transcript: 'Hello' });
  });
});
