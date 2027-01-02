/**
 * @file callSpeechRecognition.ts
 * @description The one place that decides who turns a caller's speech into text.
 *
 * A call has one recognizer. Either the server recognizes the microphone audio
 * (`null` here, the default on the web), or a recognizer on the device does it
 * and the call sends only its text (`VoiceCallDeviceTranscriber`). The call
 * itself never asks which model or platform that is.
 *
 * To add a recognizer that runs in the browser, implement
 * `CallSpeechRecognizer` and add it to `RECOGNIZERS`. Nothing else in the call
 * or on the server changes: the server already takes `device_transcript`
 * updates from any client that starts a call with `transcription: "device"`.
 *
 * Specification: specifications/features/video-call/specification.yml
 * Assertions: video-call.audio.on-device-transcription
 */

import {
  onDeviceTranscriptionActive, reportOnDeviceTranscriptionFailure, startNativeSpeech,
  type NativeSpeechSession, type NativeSpeechUpdate,
} from './nativeSpeech';

/** What a recognizer reports while the caller speaks. */
export type CallSpeechUpdate = NativeSpeechUpdate;
/** One running utterance: takes 16 kHz mono PCM16 (base64) and ends with the whole text. */
export type CallSpeechSession = NativeSpeechSession;

export interface CallSpeechOptions {
  /** Names and terms the recognizer should expect. */
  vocabulary: readonly string[];
  onUpdate: (update: CallSpeechUpdate) => void;
}

/** A speech recognizer that runs on the caller's device. */
export interface CallSpeechRecognizer {
  readonly id: string;
  /** It can recognize the next call right now (loaded, language covered, not opted out). */
  available(): boolean;
  /** Starts one utterance. */
  start(options: CallSpeechOptions): Promise<CallSpeechSession>;
  /** It failed in a call, which continues with the server; it should stay unavailable for a while. */
  reportFailure(): void;
}

/** Voz in the Apple app, reached through the app's bridge. */
const voz: CallSpeechRecognizer = {
  id: 'voz',
  available: () => onDeviceTranscriptionActive(),
  start: (options) => startNativeSpeech({ purpose: 'call', ...options }),
  reportFailure: () => reportOnDeviceTranscriptionFailure('call'),
};

/** Recognizers on the device, best first. */
const RECOGNIZERS: readonly CallSpeechRecognizer[] = [voz];

/** The recognizer for the next call, or `null` when the server recognizes it. */
export function chooseCallSpeechRecognizer(
  recognizers: readonly CallSpeechRecognizer[] = RECOGNIZERS,
): CallSpeechRecognizer | null {
  return recognizers.find((recognizer) => recognizer.available()) ?? null;
}
