/** The chooser between server recognition and a recognizer on the device, with synthetic recognizers. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chooseCallSpeechRecognizer, type CallSpeechOptions, type CallSpeechRecognizer,
} from '../callSpeechRecognition';
import { resetNativeSpeechForTests } from '../nativeSpeech';
import { VoiceCallDeviceTranscriber, type DeviceTranscriptMessage } from '../voiceCallDeviceTranscription';

function recognizer(id: string, available: boolean) {
  const heard: string[] = [];
  const started: CallSpeechOptions[] = [];
  const value: CallSpeechRecognizer = {
    id,
    available: () => available,
    start: async (options) => {
      started.push(options);
      return { append: (audio) => { heard.push(audio); }, finish: async () => 'What time is it in Oslo?', cancel: vi.fn() };
    },
    reportFailure: vi.fn(),
  };
  return { value, heard, started };
}

// contract-test: supporting surface=gui.web assertions=video-call.audio.on-device-transcription
describe('call speech recognition', () => {
  afterEach(() => resetNativeSpeechForTests());

  // contract-test: direct surface=gui.web assertions=video-call.audio.on-device-transcription
  it('uses the server on the web', () => {
    expect(chooseCallSpeechRecognizer()).toBeNull();
  });

  // contract-test: direct surface=gui.web assertions=video-call.audio.on-device-transcription
  it('takes the first recognizer that is ready', () => {
    const loading = recognizer('loading', false);
    const ready = recognizer('ready', true);
    expect(chooseCallSpeechRecognizer([loading.value, ready.value, recognizer('later', true).value])?.id).toBe('ready');
    expect(chooseCallSpeechRecognizer([loading.value])).toBeNull();
  });

  // contract-test: direct surface=gui.web assertions=video-call.audio.on-device-transcription
  it('a recognizer in the browser needs no change in the call: only its text is sent', async () => {
    const browser = recognizer('browser', true);
    const sent: DeviceTranscriptMessage[] = [];
    const transcriber = new VoiceCallDeviceTranscriber(browser.value, (message) => { sent.push(message); return true; },
      () => ['Oslo'], (error) => { throw error; });
    transcriber.audio('AAAA');
    await vi.waitFor(() => expect(browser.heard).toEqual(['AAAA']));
    browser.started[0].onUpdate({ committed: 'What time', tentative: 'is it', final: false });
    transcriber.end();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(browser.started[0].vocabulary).toEqual(['Oslo']);
    expect(sent[0]).toMatchObject({ type: 'device_transcript', text: 'What time is it', committed: 'What time', final: false });
    expect(sent[1]).toMatchObject({ text: 'What time is it in Oslo?', final: true });
    expect(JSON.stringify(sent)).not.toContain('AAAA');
  });
});
