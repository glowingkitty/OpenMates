import type { CallAudio, CallAudioPlaybackSchedule } from '../components/videocall/callAudio';
import type { SpeechAudio } from './assistantSpeechQueue';

const SAMPLE_RATE = 24_000;
const MAX_QUEUED_SAMPLES = 60 * SAMPLE_RATE;

interface Packet {
  samples: Float32Array<ArrayBuffer>;
  schedule?: CallAudioPlaybackSchedule;
}

/** Present the existing call AudioContext to the shared speech queue. */
export class AssistantSpeechPcmPlayer extends EventTarget implements SpeechAudio {
  private readonly packets: Packet[] = [];
  private playedSamples = 0;
  private queuedSamples = 0;
  private playing = false;
  private finished = false;
  private ended = false;
  private playReady: (() => void) | null = null;

  constructor(private readonly output: CallAudio, private readonly onFailure: () => void) { super(); }

  get currentTime(): number {
    const now = this.output.playbackAudioTime ?? 0;
    return (this.playedSamples + this.packets.reduce(
      (total, packet) => total + this.playedInPacket(packet, now), 0,
    )) / SAMPLE_RATE;
  }

  play(): Promise<void> {
    if (this.playing || this.ended) return Promise.resolve();
    this.playing = true;
    return new Promise(resolve => {
      this.playReady = resolve;
      this.schedule();
    });
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    const now = this.output.playbackAudioTime ?? 0;
    this.output.interrupt();
    for (const packet of this.packets) {
      const played = this.playedInPacket(packet, now);
      this.playedSamples += played;
      this.queuedSamples -= played;
      packet.samples = packet.samples.subarray(played);
      packet.schedule = undefined;
    }
    while (this.packets[0]?.samples.length === 0) this.packets.shift();
    this.releasePlay();
  }

  /** The queue never stores or seeks the live PCM source. */
  removeAttribute(): void { this.dispose(); }

  append(bytes: Uint8Array): void {
    if (bytes.length % 2 !== 0 || !bytes.length || this.queuedSamples + bytes.length / 2 > MAX_QUEUED_SAMPLES) {
      this.onFailure();
      return;
    }
    const samples = new Float32Array(bytes.length / 2);
    const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = words.getInt16(index * 2, true) / 32768;
    }
    this.packets.push({ samples });
    this.queuedSamples += samples.length;
    this.schedule();
  }

  finish(): void {
    this.finished = true;
    this.drain();
  }

  dispose(): void {
    this.pause();
    this.ended = true;
    this.packets.length = 0;
    this.queuedSamples = 0;
    this.releasePlay();
  }

  private playedInPacket(packet: Packet, now: number): number {
    if (!packet.schedule) return 0;
    return Math.max(0, Math.min(packet.samples.length, Math.floor(
      (now - packet.schedule.startTime) * SAMPLE_RATE,
    )));
  }

  private schedule(): void {
    if (!this.playing) return;
    for (const packet of this.packets) {
      if (packet.schedule) continue;
      const schedule = this.output.playPcmSamples(packet.samples, SAMPLE_RATE, () => {
        if (this.packets[0] !== packet) {
          this.onFailure();
          return;
        }
        this.playedSamples += packet.samples.length;
        this.queuedSamples -= packet.samples.length;
        this.packets.shift();
        this.drain();
      });
      if (!schedule) {
        this.onFailure();
        return;
      }
      packet.schedule = schedule;
      this.releasePlay();
    }
    this.drain();
  }

  private releasePlay(): void {
    this.playReady?.();
    this.playReady = null;
  }

  private drain(): void {
    if (!this.finished || !this.playing || this.packets.length || this.ended) return;
    this.ended = true;
    this.playing = false;
    this.releasePlay();
    this.dispatchEvent(new Event('ended'));
  }
}
