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
function installFakeApp(state = 'ready') {
  const posted: Message[] = [];
  let sessions = 0;
  const postMessage = vi.fn(async (message: Message) => {
    posted.push(message);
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

  beforeEach(() => {
    resetNativeSpeechForTests();
    localStorage.clear();
    context = new FakeAudioContext();
    vi.stubGlobal('AudioContext', class { constructor() { return context; } });
    vi.stubGlobal('WebSocket', class { constructor(url: string) { sockets.push(url); } });
    sockets.length = 0;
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
    const transcriber = new VoiceCallDeviceTranscriber((message) => { sent.push(message); return true; },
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
});
