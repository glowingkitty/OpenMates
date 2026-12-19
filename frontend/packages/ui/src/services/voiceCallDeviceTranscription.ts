/**
 * @file voiceCallDeviceTranscription.ts
 * @description The caller's side of a voice call transcribed on the phone
 * (Apple app, TASK-753).
 *
 * The call keeps its microphone capture and speech gate. Instead of sending
 * `mic_audio`, each spoken utterance (gate audio until the gate's end of
 * speech) goes to one on-device transcription session, and only its text goes
 * to the call server as `device_transcript` updates: the whole text so far,
 * the committed prefix, and a final update when the utterance ends. The server
 * then runs the same turn handling as for server transcription
 * (`backend/shared/providers/device_voice.py`).
 *
 * Specification: specifications/features/video-call/specification.yml
 * Assertions: video-call.audio.on-device-transcription
 */

import { speechText, startNativeSpeech, type NativeSpeechSession } from './nativeSpeech';

// About 1.3 s of gate audio while the phone's transcriber starts.
const MAX_QUEUED_CHUNKS = 64;

export interface DeviceTranscriptMessage {
  type: 'device_transcript';
  utterance_id: string;
  text: string;
  committed: string;
  final: boolean;
}

export class VoiceCallDeviceTranscriber {
  private utterance: {
    id: string;
    session: NativeSpeechSession | null;
    queued: string[];
    ending: boolean;
    cancelled: boolean;
    lastSent: string;
  } | null = null;
  private counter = 0;
  private readonly prefix = Math.random().toString(36).slice(2, 10);

  constructor(
    private readonly send: (message: DeviceTranscriptMessage) => boolean,
    private readonly vocabulary: () => readonly string[],
    private readonly onError: (error: Error) => void,
  ) {}

  /** One chunk of gated microphone audio (16 kHz PCM16, base64). */
  audio(data: string): void {
    const current = this.utterance ?? this.begin();
    if (current.session) current.session.append(data);
    else if (current.queued.length < MAX_QUEUED_CHUNKS) current.queued.push(data);
  }

  /** The speech gate heard the end of speech: finish this utterance. */
  end(): void {
    const current = this.utterance;
    if (!current || current.ending) return;
    current.ending = true;
    this.utterance = null;
    if (current.session) void this.complete(current);
  }

  /** Mute, hangup or a lost call: drop the utterance without sending it. */
  cancel(): void {
    const current = this.utterance;
    this.utterance = null;
    if (!current) return;
    current.cancelled = true;
    current.session?.cancel();
  }

  private begin() {
    this.counter += 1;
    const current = {
      id: `${this.prefix}-${this.counter}`,
      session: null as NativeSpeechSession | null,
      queued: [] as string[],
      ending: false,
      cancelled: false,
      lastSent: '',
    };
    this.utterance = current;
    void startNativeSpeech({
      purpose: 'call',
      vocabulary: this.vocabulary(),
      onUpdate: (update) => {
        if (current.cancelled || update.final) return;
        const text = speechText(update);
        if (!text || text === current.lastSent) return;
        current.lastSent = text;
        this.send({ type: 'device_transcript', utterance_id: current.id, text,
          committed: update.committed.trim(), final: false });
      },
    }).then((session) => {
      if (current.cancelled) {
        session.cancel();
        return;
      }
      current.session = session;
      for (const chunk of current.queued.splice(0)) session.append(chunk);
      if (current.ending) void this.complete(current);
    }, (error) => {
      if (!current.cancelled) this.onError(error instanceof Error ? error : new Error('On-device transcription failed'));
    });
    return current;
  }

  private async complete(current: NonNullable<VoiceCallDeviceTranscriber['utterance']>): Promise<void> {
    try {
      const text = (await current.session!.finish()) || current.lastSent;
      if (current.cancelled) return;
      this.send({ type: 'device_transcript', utterance_id: current.id, text, committed: text, final: true });
    } catch (error) {
      if (!current.cancelled) this.onError(error instanceof Error ? error : new Error('On-device transcription failed'));
    }
  }
}
