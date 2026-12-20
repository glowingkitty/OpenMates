/**
 * @file onDeviceTranscription.ts
 * @description Dictation transcribed on the phone (Apple app, TASK-753).
 *
 * The same handle as server dictation (`AudioRealtimeTranscriptionHandle`), so
 * the message field, Report Issue and workflow dictation need no changes: live
 * text arrives through `onTranscript`, `transcription` resolves with the final
 * text and `correction` resolves as skipped. There is no server correction
 * pass, so dictation works fully offline and costs nothing.
 *
 * When the phone's transcriber fails (does not start in time, stops answering
 * or refuses audio), the recording is not lost: the audio captured so far is
 * handed to `fallback`, which continues on the server, and the handle follows
 * that recording from then on. The next recordings use the server for a while
 * (`reportOnDeviceTranscriptionFailure`).
 *
 * Specification: specifications/features/apple-on-device-speech/specification.yml
 * Assertions: apple-on-device-speech.default-on-device
 */

import type {
  AudioRealtimeTranscriptionHandle,
  RealtimeCorrectionResult,
  RealtimeTranscriptionResult,
} from './audioRealtimeTranscription';
import { downsampleAudio, pcm16Base64 } from './pcmAudio';
import {
  reportOnDeviceTranscriptionFailure, speechText, startNativeSpeech, type NativeSpeechSession,
} from './nativeSpeech';

export const ON_DEVICE_TRANSCRIPTION_MODEL = 'voz-on-device';
// Audio captured while the phone's transcriber starts (about 2 s).
const MAX_QUEUED_CHUNKS = 48;
// Audio kept for a server fallback: about five minutes of 16 kHz PCM chunks.
const MAX_RECORDED_CHUNKS = 7_200;

interface OnDeviceOptions {
  onTranscript?: (transcript: string) => void;
  onStatus?: (status: 'connecting' | 'listening' | 'correcting' | 'failed') => void;
  /** Recognition hints (chat title words, names); optional for dictation. */
  vocabulary?: readonly string[];
  /**
   * Continues this recording on the server with the audio captured so far
   * (16 kHz PCM16 base64 chunks, oldest first). Without it a failure rejects.
   */
  fallback?: (recorded: string[]) => AudioRealtimeTranscriptionHandle;
}

export function startOnDeviceTranscription(
  stream: MediaStream,
  options: OnDeviceOptions = {},
): AudioRealtimeTranscriptionHandle {
  let session: NativeSpeechSession | null = null;
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;
  let finished = false;
  let cancelled = false;
  let settled = false;
  let live = '';
  const queued: string[] = [];
  let recorded: string[] | null = options.fallback ? [] : null;
  let server: AudioRealtimeTranscriptionHandle | null = null;
  let chatId: string | null = null;

  let resolveTranscription!: (value: RealtimeTranscriptionResult) => void;
  let rejectTranscription!: (reason: Error) => void;
  let resolveCorrection!: (value: RealtimeCorrectionResult) => void;
  let rejectCorrection!: (reason: Error) => void;
  const transcription = new Promise<RealtimeTranscriptionResult>((resolve, reject) => {
    resolveTranscription = resolve;
    rejectTranscription = reject;
  });
  const correction = new Promise<RealtimeCorrectionResult>((resolve, reject) => {
    resolveCorrection = resolve;
    rejectCorrection = reject;
  });
  void transcription.catch(() => undefined);
  void correction.catch(() => undefined);

  const stopAudioGraph = () => {
    processor?.disconnect();
    source?.disconnect();
    silentGain?.disconnect();
    processor = source = silentGain = null;
    const closing = context;
    context = null;
    if (closing && closing.state !== 'closed') void closing.close().catch(() => undefined);
  };

  const fail = (message: string | Error) => {
    if (settled) return;
    settled = true;
    cancelled = true;
    options.onStatus?.('failed');
    stopAudioGraph();
    session?.cancel();
    const error = message instanceof Error ? message : new Error(message);
    rejectTranscription(error);
    rejectCorrection(error);
  };

  /** The phone could not transcribe: continue on the server, or fail without a fallback. */
  const fallBack = (reason: string | Error) => {
    if (settled || server) return;
    const audio = recorded;
    if (!options.fallback || !audio) { fail(reason); return; }
    reportOnDeviceTranscriptionFailure('dictation');
    session?.cancel();
    session = null;
    stopAudioGraph();
    recorded = null;
    queued.length = 0;
    const next = options.fallback(audio);
    server = next;
    if (chatId) next.setChatId(chatId);
    next.transcription.then((value) => { settled = true; resolveTranscription(value); },
      (error: Error) => { settled = true; rejectTranscription(error); });
    next.correction.then(resolveCorrection, rejectCorrection);
    if (finished) next.finish();
  };

  const complete = async () => {
    if (!session || settled) return;
    try {
      const text = (await session.finish()) || live;
      if (settled) return;
      settled = true;
      options.onTranscript?.(text);
      const result = { transcript: text, model: ON_DEVICE_TRANSCRIPTION_MODEL };
      resolveTranscription(result);
      resolveCorrection({ ...result, transcriptOriginal: text, useCorrected: false, correctionSkipped: true });
    } catch (error) {
      fallBack(error instanceof Error ? error : 'On-device transcription failed');
    }
  };

  options.onStatus?.('connecting');
  void startNativeSpeech({
    purpose: 'dictation',
    vocabulary: options.vocabulary ?? [],
    onUpdate: (update) => {
      if (settled || server) return;
      live = speechText(update);
      options.onTranscript?.(live);
    },
  }).then((started) => {
    if (cancelled || server) {
      started.cancel();
      return;
    }
    session = started;
    options.onStatus?.('listening');
    for (const chunk of queued.splice(0)) started.append(chunk);
    if (finished) void complete();
  }, (error) => fallBack(error instanceof Error ? error : 'On-device transcription failed'));

  try {
    const audioWindow = window as typeof window & { webkitAudioContext?: typeof AudioContext };
    const AudioContextConstructor = window.AudioContext ?? audioWindow.webkitAudioContext;
    if (!AudioContextConstructor) throw new Error('Web Audio API is unavailable');
    context = new AudioContextConstructor();
    source = context.createMediaStreamSource(stream);
    processor = context.createScriptProcessor(2048, 1, 1);
    silentGain = context.createGain();
    silentGain.gain.value = 0;
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(context.destination);
    processor.onaudioprocess = (event) => {
      if (finished || cancelled || server) return;
      const audio = pcm16Base64(downsampleAudio(event.inputBuffer.getChannelData(0), event.inputBuffer.sampleRate));
      if (recorded) {
        if (recorded.length < MAX_RECORDED_CHUNKS) recorded.push(audio);
        else recorded = null;
      }
      if (session) session.append(audio);
      else if (queued.length < MAX_QUEUED_CHUNKS) queued.push(audio);
      else fallBack('On-device transcription did not start in time');
    };
    if (context.state === 'suspended') void context.resume();
  } catch (error) {
    fail(error instanceof Error ? error : 'On-device transcription failed');
  }

  return {
    transcription,
    correction,
    finish() {
      if (finished || cancelled) return;
      finished = true;
      if (server) { server.finish(); return; }
      stopAudioGraph();
      void complete();
    },
    cancel() {
      if (cancelled) return;
      if (server) { cancelled = true; server.cancel(); return; }
      fail('Realtime transcription cancelled');
    },
    // Only a server fallback bills a session, so only it needs the chat.
    setChatId(id: string) {
      chatId = id;
      server?.setChatId(id);
    },
  };
}
