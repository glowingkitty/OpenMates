/**
 * Ephemeral audio I/O for the isolated video call experiment.
 * Browser echo cancellation prepares the microphone before the WebSocket opens.
 * PCM16 input is sent at 16 kHz and model PCM16 is scheduled at 24 kHz.
 * Every track, node, context and queued source is released on stop.
 */
import { VoiceCallOwnVoice } from '../../services/voiceCallOwnVoice';

export function pcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => {
    const clipped = Math.max(-1, Math.min(1, sample));
    view.setInt16(index * 2, clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff, true);
  });
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(offset, offset + 0x8000)));
  }
  return btoa(binary);
}

export function downsample(samples: Float32Array, sourceRate: number, targetRate = 16_000): Float32Array {
  if (sourceRate <= targetRate) return samples;
  const ratio = sourceRate / targetRate;
  const result = new Float32Array(Math.floor(samples.length / ratio));
  for (let index = 0; index < result.length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(samples.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let sample = start; sample < end; sample += 1) sum += samples[sample];
    result[index] = sum / Math.max(1, end - start);
  }
  return result;
}

export function decodePcm16(data: string): Float32Array {
  const binary = atob(data);
  if (binary.length % 2) throw new Error('Invalid PCM chunk');
  const result = new Float32Array(binary.length / 2);
  for (let index = 0; index < result.length; index += 1) {
    const value = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8);
    const signed = value >= 0x8000 ? value - 0x10000 : value;
    result[index] = signed / (signed < 0 ? 0x8000 : 0x7fff);
  }
  return result;
}

/** Scheduled playback uses AudioContext seconds, which pause on OS suspension. */
export interface CallAudioPlaybackSchedule {
  startTime: number;
  duration: number;
  sampleRate: number;
}

export class CallAudio {
  private context: AudioContext | null = null;
  private resumePending: Promise<void> | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private videoBuffer: AudioBuffer | null = null;
  private videoPlayback: AudioBufferSourceNode | null = null;
  private videoGain: GainNode | null = null;
  private requestedVideoGain = 0.2;
  private videoElement: HTMLVideoElement | null = null;
  private videoFetch: AbortController | null = null;
  private videoGeneration = 0;
  private playback = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private generation = 0;
  private stopped = false;
  private micEnabled = true;
  private speakingTimeout: ReturnType<typeof setTimeout> | null = null;
  private interrupted = false;
  private interruptionListener: ((interrupted: boolean) => void) | null = null;
  private trackCleanup: (() => void) | null = null;
  private readonly ownVoice = new VoiceCallOwnVoice();
  private onlyOwnVoice = false;

  constructor(private onMicAudio: (data: string) => void, private onSpeaking: (user: boolean, model: boolean) => void) {}

  /** Keep capture alive for echo cancellation while a call connects or is muted. */
  setMicEnabled(enabled: boolean): void {
    this.micEnabled = enabled;
    if (!enabled) this.onSpeaking(false, this.playback.size > 0);
  }

  /** Notified when capture stops producing audio (OS interruption) and when it works again. */
  setInterruptionListener(listener: ((interrupted: boolean) => void) | null): void {
    this.interruptionListener = listener;
  }

  /** The latest piece of the microphone held nothing but what this call plays itself. */
  get hearsOnlyItself(): boolean { return this.onlyOwnVoice; }

  get captureInterrupted(): boolean { return this.interrupted; }

  /** Capture is interrupted when the context is not running or the track is muted/ended. */
  private evaluateInterruption(): void {
    if (this.stopped) return;
    const track = this.stream?.getAudioTracks()[0];
    const interrupted = this.context?.state !== 'running' || !track || track.muted || track.readyState === 'ended';
    if (interrupted === this.interrupted) return;
    this.interrupted = interrupted;
    this.interruptionListener?.(interrupted);
  }

  /**
   * Bring capture back after the OS interrupted it (page returned from the
   * background): resume the context and, if the track ended, capture again.
   * Resolves true only when audio can flow; rejects if the microphone is refused.
   */
  async recover(): Promise<boolean> {
    if (this.stopped || !this.context) return false;
    const generation = this.generation;
    const context = this.context;
    if (context.state !== 'running') {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.requestResume(context),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Audio could not resume')), 3000); }),
        ]);
      } catch { /* The state check below decides whether capture can continue. */ }
      finally { clearTimeout(timer); }
    }
    if (this.stopped || generation !== this.generation) return false;
    const track = this.stream?.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      if (this.stopped || generation !== this.generation) {
        stream.getTracks().forEach((candidate) => candidate.stop());
        return false;
      }
      this.disconnectCapture();
      this.stream = stream;
      this.connectStream(stream);
    }
    this.evaluateInterruption();
    return !this.interrupted;
  }

  // Called synchronously by the Start button, while its activation is still available.
  unlock(): void {
    if (this.stopped) return;
    const context = this.context ?? new AudioContext();
    if (!this.context) context.addEventListener('statechange', () => this.evaluateInterruption());
    this.context = context;
    if (context.state !== 'running' && context.state !== 'closed' && !this.resumePending) {
      void this.requestResume(context).catch(() => {});
    }
  }

  private requestResume(context: AudioContext): Promise<void> {
    const pending = context.resume();
    this.resumePending = pending;
    void pending.catch(() => {}).finally(() => {
      if (this.resumePending === pending) this.resumePending = null;
    });
    return pending;
  }

  async start(): Promise<void> {
    const generation = ++this.generation;
    this.stopped = false;
    this.unlock();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    if (this.stopped || generation !== this.generation) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    // Requested processing is not proof that the browser applied it, especially
    // with external speakers. Capture only known settings, never device IDs or labels.
    let settings: MediaTrackSettings = {};
    try { settings = stream.getAudioTracks?.()[0]?.getSettings?.() ?? {}; }
    catch { /* Diagnostics must not interrupt otherwise working capture. */ }
    const echoCancellation: unknown = settings.echoCancellation;
    console.info('[VoiceCall] Microphone processing', {
      echoCancellation: typeof echoCancellation === 'boolean'
        || echoCancellation === 'all' || echoCancellation === 'remote-only'
        ? echoCancellation : null,
      noiseSuppression: typeof settings.noiseSuppression === 'boolean' ? settings.noiseSuppression : null,
      autoGainControl: typeof settings.autoGainControl === 'boolean' ? settings.autoGainControl : null,
    });
    const context = this.context!;
    // A native microphone permission prompt can suspend/interrupt the context
    // after the Start gesture already unlocked it. That earlier resume is not
    // capture readiness: request it again after permission, including Safari's
    // interrupted state, before accepting any input frames.
    try {
      if (context.state !== 'running') {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            this.requestResume(context),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Microphone audio could not resume')), 3000); }),
          ]);
        } finally { clearTimeout(timer); }
      }
      if (this.stopped || generation !== this.generation) return;
      if (context.state !== 'running') throw new Error('Microphone audio is not running');
    } catch (error) {
      if (this.stopped || generation !== this.generation) return;
      this.stop();
      throw error;
    }
    this.connectStream(stream);
  }

  private connectStream(stream: MediaStream): void {
    const context = this.context!;
    this.source = context.createMediaStreamSource(stream);
    this.processor = context.createScriptProcessor(2048, 1, 1);
    this.silentGain = context.createGain();
    this.silentGain.gain.value = 0;
    this.source.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(context.destination);
    this.processor.onaudioprocess = (event) => {
      if (this.stopped) return;
      const input = event.inputBuffer.getChannelData(0);
      const rms = Math.sqrt(input.reduce((sum, value) => sum + value * value, 0) / input.length);
      this.onSpeaking(this.micEnabled && rms > 0.045, this.playback.size > 0);
      this.onlyOwnVoice = this.ownVoice.isOwn(input, event.inputBuffer.sampleRate, context.currentTime);
      if (this.micEnabled) this.onMicAudio(pcm16Base64(downsample(input, event.inputBuffer.sampleRate)));
    };
    const track = stream.getAudioTracks()[0];
    const check = () => this.evaluateInterruption();
    for (const type of ['mute', 'unmute', 'ended'] as const) track?.addEventListener(type, check);
    this.trackCleanup = () => { for (const type of ['mute', 'unmute', 'ended'] as const) track?.removeEventListener(type, check); };
    this.evaluateInterruption();
  }

  private disconnectCapture(): void {
    this.trackCleanup?.();
    this.trackCleanup = null;
    if (this.processor) this.processor.onaudioprocess = null;
    this.source?.disconnect();
    this.processor?.disconnect();
    this.silentGain?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.source = null;
    this.processor = null;
    this.silentGain = null;
    this.stream = null;
  }

  setVideoElement(video: HTMLVideoElement | null): void {
    if (this.videoElement === video || this.stopped) return;
    this.videoGeneration += 1;
    this.videoFetch?.abort();
    this.videoFetch = null;
    this.stopVideoAudio();
    this.videoGain?.disconnect();
    this.videoBuffer = null;
    this.videoGain = null;
    this.videoElement?.removeEventListener('playing', this.syncVideoAudio);
    this.videoElement?.removeEventListener('pause', this.syncVideoAudio);
    this.videoElement?.removeEventListener('seeked', this.syncVideoAudio);
    this.videoElement = video;
    if (!video || !this.context) return;
    const gain = this.context.createGain();
    gain.gain.value = this.requestedVideoGain;
    gain.connect(this.context.destination);
    this.videoGain = gain;
    video.addEventListener('playing', this.syncVideoAudio);
    video.addEventListener('pause', this.syncVideoAudio);
    video.addEventListener('seeked', this.syncVideoAudio);
    const generation = this.videoGeneration;
    const context = this.context;
    const url = video.currentSrc || video.src;
    const fetchController = new AbortController();
    this.videoFetch = fetchController;
    void (async () => {
      try {
        const response = await fetch(url, { signal: fetchController.signal });
        const buffer = await context.decodeAudioData(await response.arrayBuffer());
        if (this.stopped || generation !== this.videoGeneration) return;
        this.videoBuffer = buffer;
        this.syncVideoAudio();
      } catch { /* A silent or undecodable clip still plays its visual. */ }
      finally { if (this.videoFetch === fetchController) this.videoFetch = null; }
    })();
  }

  private stopVideoAudio(): void {
    if (!this.videoPlayback) return;
    this.videoPlayback.onended = null;
    try { this.videoPlayback.stop(); } catch { /* Already ended. */ }
    this.videoPlayback.disconnect();
    this.videoPlayback = null;
  }

  private syncVideoAudio = (): void => {
    this.stopVideoAudio();
    const video = this.videoElement;
    if (!video || video.paused || video.ended || !this.videoBuffer || !this.videoGain || !this.context) return;
    const offset = Math.max(0, video.currentTime);
    if (offset >= this.videoBuffer.duration) return;
    const source = this.context.createBufferSource();
    source.buffer = this.videoBuffer;
    source.connect(this.videoGain);
    source.onended = () => { if (this.videoPlayback === source) this.videoPlayback = null; source.disconnect(); };
    this.videoPlayback = source;
    source.start(0, offset);
  };

  setVideoGain(value: number): void {
    this.requestedVideoGain = value;
    if (this.videoGain) this.videoGain.gain.value = value;
  }

  get playbackAudioTime(): number | null { return this.context?.currentTime ?? null; }

  playPcm16(data: string, sampleRate = 24_000): CallAudioPlaybackSchedule | null {
    return this.playPcmSamples(decodePcm16(data), sampleRate);
  }

  playPcmSamples(samples: Float32Array, sampleRate: number, played?: () => void): CallAudioPlaybackSchedule | null {
    if (this.stopped || !this.context) return null;
    if (!samples.length) return null;
    const buffer = this.context.createBuffer(1, samples.length, sampleRate);
    const channel = new Float32Array(samples.length);
    channel.set(samples);
    buffer.copyToChannel(channel, 0);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    const start = Math.max(this.context.currentTime + 0.025, this.nextStart);
    this.nextStart = start + buffer.duration;
    this.playback.add(source);
    this.onSpeaking(false, true);
    source.onended = () => {
      this.playback.delete(source);
      source.disconnect();
      if (this.playback.size === 0) this.onSpeaking(false, false);
      played?.();
    };
    source.start(start);
    this.ownVoice.play(samples, sampleRate, start);
    return { startTime: start, duration: buffer.duration, sampleRate };
  }

  interrupt(): void {
    this.nextStart = 0;
    this.playback.forEach((source) => {
      source.onended = null;
      try { source.stop(); } catch { /* Already ended. */ }
      source.disconnect();
    });
    this.playback.clear();
    if (this.context) this.ownVoice.cut(this.context.currentTime);
    this.onSpeaking(false, false);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.generation += 1;
    this.interrupt();
    if (this.speakingTimeout) clearTimeout(this.speakingTimeout);
    this.disconnectCapture();
    this.videoGeneration += 1;
    this.videoFetch?.abort();
    this.videoFetch = null;
    this.stopVideoAudio();
    this.videoGain?.disconnect();
    this.videoElement?.removeEventListener('playing', this.syncVideoAudio);
    this.videoElement?.removeEventListener('pause', this.syncVideoAudio);
    this.videoElement?.removeEventListener('seeked', this.syncVideoAudio);
    this.videoBuffer = null;
    this.videoGain = null;
    this.videoElement = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') void context.close();
  }
}
