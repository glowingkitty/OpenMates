/** Local microphone gate. Captured speech never waits for model loading. */
import { VoiceCallEnergyEndpoint } from './voiceCallEnergyEndpoint';

export interface VoiceDetectorCallbacks {
  onResult: (probability: number, samples: number) => void;
  onFailure: (reason?: string) => void;
}

export interface VoiceDetector {
  push: (samples: Float32Array) => void;
  reset: () => void;
  stop: () => void;
}

interface GateOptions {
  onAudio: (data: string) => void;
  onAudioEnd: (verifiedSilence: boolean) => void;
  onState: (state: { inputIdle: boolean; userSpeaking: boolean }) => void;
  /** Fatal input/startup overflow only. Detector failures recover continuous upload. */
  onError: () => void;
  createDetector?: (callbacks: VoiceDetectorCallbacks, signal: AbortSignal) => Promise<VoiceDetector>;
}

interface Chunk { data: string; samples: number; hasSignal: boolean }
const RATE = 16_000;
const STARTUP_SAMPLES = RATE * 10;
const RING_SAMPLES = RATE * 0.4;
// Leave voiced endings time to reach the provider before stopping uploads.
const QUIET_TAIL_SAMPLES = RATE * 0.64;
const VERIFIED_QUIET_TAIL_SAMPLES = RATE * 0.32;
// A main-thread stall (call startup, WKWebView layout, sync work) delays
// results without the detector being broken: resynchronize instead of giving
// up, and treat only a long silence from a busy worker as a hang.
const MAX_PENDING_SAMPLES = RATE * 1.5;
const RESULT_TIMEOUT_MS = 3_000;
// Without the speech model: energy endpoint against the room's noise floor.
const FALLBACK_QUIET_TAIL_SAMPLES = RATE * 0.8;
const FALLBACK_MAX_TURN_SAMPLES = RATE * 30;
// Only digital silence is trusted when the detector is unavailable, allowing one bit of noise.
const DIGITAL_SILENCE_LIMIT = 1 / 0x8000;

function unpack(data: string): { pcm: Float32Array; samples: number; hasSignal: boolean } {
  const bytes = atob(data);
  if (bytes.length % 2) throw new Error('Invalid PCM16');
  const pcm = new Float32Array(bytes.length / 2);
  let hasSignal = false;
  for (let i = 0; i < pcm.length; i++) {
    const value = bytes.charCodeAt(i * 2) | (bytes.charCodeAt(i * 2 + 1) << 8);
    pcm[i] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
    hasSignal ||= Math.abs(pcm[i]) > DIGITAL_SILENCE_LIMIT;
  }
  return { pcm, samples: pcm.length, hasSignal };
}

export class VoiceCallAudioGate {
  private started = false;
  private stopped = false;
  private live = false;
  private muted = false;
  private generation = 0;
  private loading = false;
  private loadAbort: AbortController | null = null;
  private disabled = false;
  private detector: VoiceDetector | null = null;
  private startup: Chunk[] = [];
  private startupSamples = 0;
  private ring: Chunk[] = [];
  private ringSamples = 0;
  private fastEndpoint = false;
  private heardClearSpeech = false;
  private pendingSamples = 0;
  /** Pieces the detector has not answered yet: how long, and whether they are the call's own voice. */
  private origins: { samples: number; own: boolean }[] = [];
  private lastResultAt = 0;
  private silenceSamples = 0;
  private quietSpeakingSamples = 0;
  private idle = false;
  private speaking = false;
  private streamOpen = false;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private energy: VoiceCallEnergyEndpoint | null = null;
  private resyncs = 0;

  constructor(private options: GateOptions) {}

  /** Synchronous: importing, fetching, compiling and warming all happen in the background. */
  start(): void {
    if (this.stopped) return;
    this.started = true;
    this.loadDetector();
  }

  setVerifiedEndpoint(enabled: boolean): void {
    this.fastEndpoint = enabled;
  }

  setLive(live: boolean): void {
    if (this.stopped || live === this.live) return;
    this.live = live;
    if (!live) {
      this.clearAudio();
      this.resetDetection();
      return;
    }
    const startup = this.startup;
    this.startup = [];
    this.startupSamples = 0;
    if (!this.muted) for (const chunk of startup) this.send(chunk.data);
    this.loadDetector();
  }

  /** `own`: nothing but the call's own voice in the microphone. It never opens it or keeps it open. */
  push(data: string, own = false): void {
    if (this.stopped || this.muted) return;
    // Bound malformed/oversized input before allocating a decoded PCM array.
    if (data.length > Math.ceil(STARTUP_SAMPLES * 2 / 3) * 4) {
      this.fatal();
      return;
    }
    let decoded: ReturnType<typeof unpack>;
    try { decoded = unpack(data); }
    catch { this.fatal(); return; }
    const { samples, pcm, hasSignal } = decoded;
    this.lastPcm = pcm;
    const chunk = { data, samples, hasSignal };
    if (!samples) return;
    if (!this.live) {
      if (this.startupSamples + samples > STARTUP_SAMPLES) { this.fatal(); return; }
      this.startup.push(chunk);
      this.startupSamples += samples;
      return;
    }

    // Fail open before adding audio to the ring if detector latency could exceed its history.
    if (this.detector && samples > MAX_PENDING_SAMPLES) this.detectorFailed('oversized_chunk');
    else if (this.detector && this.pendingSamples + samples > MAX_PENDING_SAMPLES) this.resync();
    if (this.disabled) {
      this.pushWithoutDetector(chunk, own);
      return;
    }
    if (this.idle) this.remember(chunk);
    else this.send(data);
    if (this.detector) {
      if (!this.pendingSamples) this.lastResultAt = Date.now();
      this.pendingSamples += samples;
      this.origins.push({ samples, own });
      try { this.detector.push(pcm); }
      catch (error) { this.detectorFailed(`push_failed:${errorName(error)}`); }
    }
  }

  setMuted(muted: boolean): void {
    if (this.stopped || muted === this.muted) return;
    this.muted = muted;
    this.clearAudio();
    this.resetDetection();
    if (muted) this.endStream(false);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.generation++;
    this.clearTimers();
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.detector?.stop();
    this.detector = null;
    this.clearAudio();
    this.setState(false, false);
  }

  private send(data: string): void {
    if (!this.live || this.muted || this.stopped) return;
    this.streamOpen = true;
    this.options.onAudio(data);
  }

  private endStream(verifiedSilence: boolean): void {
    if (!this.streamOpen) return;
    this.streamOpen = false;
    this.heardClearSpeech = false;
    this.options.onAudioEnd(verifiedSilence);
  }

  private setState(inputIdle: boolean, userSpeaking: boolean): void {
    if (this.idle === inputIdle && this.speaking === userSpeaking) return;
    this.idle = inputIdle;
    this.speaking = userSpeaking;
    this.options.onState({ inputIdle, userSpeaking });
  }

  private remember(chunk: Chunk): void {
    this.ring.push(chunk);
    this.ringSamples += chunk.samples;
    while (this.ringSamples > RING_SAMPLES) {
      const first = this.ring[0];
      const trim = Math.min(first.samples, this.ringSamples - RING_SAMPLES);
      this.ringSamples -= trim;
      if (trim === first.samples) this.ring.shift();
      else {
        this.ring[0] = { ...first, data: btoa(atob(first.data).slice(trim * 2)), samples: first.samples - trim };
      }
    }
  }

  private resume(): void {
    this.setState(false, this.speaking);
    const ring = this.ring;
    this.ring = [];
    this.ringSamples = 0;
    for (const chunk of ring) this.send(chunk.data);
  }

  private energyEndpoint(): VoiceCallEnergyEndpoint {
    this.energy ??= new VoiceCallEnergyEndpoint({
      quietTailSamples: FALLBACK_QUIET_TAIL_SAMPLES,
      maxTurnSamples: FALLBACK_MAX_TURN_SAMPLES,
    });
    return this.energy;
  }

  /** Whether the next `samples` that the detector answers were the call's own voice throughout. */
  private takeOrigin(samples: number): boolean {
    let own = true;
    for (let left = samples; left > 0 && this.origins.length;) {
      const first = this.origins[0];
      own &&= first.own;
      const used = Math.min(left, first.samples);
      first.samples -= used;
      left -= used;
      if (!first.samples) this.origins.shift();
    }
    return own;
  }

  private pushWithoutDetector(chunk: Chunk, own: boolean): void {
    if (own && this.idle) { this.remember(chunk); return; }
    const { decision, endTurn } = this.energyEndpoint().push(this.lastPcm ?? new Float32Array(0));
    if (decision === 'speech') {
      // Announce speech before replaying the prefix, as the model path does,
      // so the call UI and its resume handling see the user speaking.
      this.setState(this.idle, true);
      if (this.idle || this.ring.length) this.resume();
      this.send(chunk.data);
    } else if (this.idle) this.remember(chunk);
    else this.send(chunk.data);
    if (endTurn && !this.idle) {
      this.setState(true, false);
      this.endStream(true);
    }
  }

  /** Drops the detector's backlog after a stall; audio keeps flowing. */
  private resync(): void {
    this.resyncs++;
    if (this.resyncs === 1 || this.resyncs % 20 === 0) {
      console.info(`[VoiceCall] Speech detection resynchronized after a stall count=${this.resyncs}`);
    }
    this.pendingSamples = 0;
    this.origins = [];
    this.lastResultAt = Date.now();
    try { this.detector?.reset(); }
    catch (error) { this.detectorFailed(`reset_failed:${errorName(error)}`); }
  }

  private result(heard: number, samples: number): void {
    if (!this.detector || !this.live || this.muted) return;
    if (!Number.isFinite(heard) || heard < 0 || heard > 1 || samples !== 512) {
      this.detectorFailed('invalid_result');
      return;
    }
    // A result for audio dropped by a resync can still arrive; ignore it.
    if (samples > this.pendingSamples) return;
    this.pendingSamples -= samples;
    const probability = this.takeOrigin(samples) ? 0 : heard;
    this.lastResultAt = Date.now();
    // Ambiguous frames never count as verified silence. No minimum utterance duration:
    // a single positive 32 ms frame resumes uploads, including very short "yes"/"stop".
    if (probability >= 0.35) {
      if (probability >= 0.7) this.heardClearSpeech = true;
      this.silenceSamples = 0;
      this.quietSpeakingSamples = 0;
      this.setState(this.idle, true);
      if (this.idle) this.resume();
      return;
    }
    if (probability > 0.2) {
      // Uncertain frames interrupt consecutive verified quiet without declaring
      // speech or clearing an existing speaking indication. Only <= .2 is quiet.
      this.silenceSamples = 0;
      this.quietSpeakingSamples = 0;
      return;
    }
    this.silenceSamples += samples;
    this.quietSpeakingSamples += samples;
    if (this.quietSpeakingSamples >= RATE * 0.16 && this.speaking) this.setState(this.idle, false);
    const required = this.fastEndpoint && this.heardClearSpeech ? VERIFIED_QUIET_TAIL_SAMPLES : QUIET_TAIL_SAMPLES;
    if (!this.idle && this.silenceSamples >= required) {
      this.setState(true, false);
      this.endStream(true);
    }
  }

  private loadDetector(): void {
    if (!this.started || !this.live || this.stopped || this.loading || this.detector || this.disabled) return;
    this.loading = true;
    const generation = this.generation;
    const abort = new AbortController();
    this.loadAbort = abort;
    const valid = () => !this.stopped && !this.disabled && generation === this.generation;
    this.loadTimer = setTimeout(() => { if (valid()) this.detectorFailed('load_timeout'); }, 30_000);
    const factory = this.options.createDetector ?? (async (callbacks: VoiceDetectorCallbacks, signal: AbortSignal) => {
      const { createVoiceCallDetector } = await import('./voiceCallDetector');
      return createVoiceCallDetector(callbacks, signal);
    });
    void Promise.resolve().then(() => factory({
      onResult: (probability, samples) => { if (valid()) this.result(probability, samples); },
      onFailure: (reason) => { if (valid()) this.detectorFailed(reason ?? 'worker_failed'); },
    }, abort.signal)).then((detector) => {
      if (!valid()) { detector.stop(); return; }
      if (this.loadTimer) clearTimeout(this.loadTimer);
      this.loadTimer = null;
      this.loading = false;
      this.detector = detector;
      this.resetDetection();
      if (!this.detector) return;
      this.healthTimer = setInterval(() => {
        if (this.pendingSamples >= 512 && Date.now() - this.lastResultAt >= RESULT_TIMEOUT_MS) {
          this.detectorFailed('result_timeout');
        }
      }, 100);
    }).catch((error: unknown) => { if (valid()) this.detectorFailed(`load_failed:${errorName(error)}`); });
  }

  private resetDetection(): void {
    this.heardClearSpeech = false;
    this.pendingSamples = 0;
    this.origins = [];
    this.silenceSamples = 0;
    this.quietSpeakingSamples = 0;
    this.lastResultAt = Date.now();
    this.setState(false, false);
    try { this.detector?.reset(); }
    catch (error) { this.detectorFailed(`reset_failed:${errorName(error)}`); }
  }

  private detectorFailed(reason: string): void {
    if (this.disabled || this.stopped) return;
    this.disabled = true;
    this.loading = false;
    this.clearTimers();
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.detector?.stop();
    this.detector = null;
    this.pendingSamples = 0;
    this.silenceSamples = 0;
    this.setState(this.idle, false);
    if (this.ring.some((chunk) => chunk.hasSignal)) this.resume();
    // Category and error name only: never audio, transcript or user data.
    console.warn(`[VoiceCall] Local speech detection unavailable reason=${reason}; using energy fallback`);
  }

  private clearTimers(): void {
    if (this.loadTimer) clearTimeout(this.loadTimer);
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.loadTimer = null;
    this.healthTimer = null;
  }

  private clearAudio(): void {
    this.startup = [];
    this.startupSamples = 0;
    this.ring = [];
    this.ringSamples = 0;
  }

  private lastPcm: Float32Array | null = null;

  private fatal(): void {
    this.stop();
    this.options.onError();
  }
}

/** Error class and a bounded message: enough to tell a missing asset from a WebKit refusal. */
function errorName(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  return `${error.name}${error.message ? `(${error.message.replace(/\s+/g, ' ').slice(0, 120)})` : ''}`;
}
