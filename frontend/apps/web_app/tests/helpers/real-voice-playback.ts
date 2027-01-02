import type { Page } from '@playwright/test';

export type VoiceSpeechIdentity = { callId: string; chatId: string; messageId: string; trackId: string };
type Signal = { first: number; last: number; samples: number };
type OutputSignal = Signal & { source: string; since: number; currentTime: number; ended?: number };
type VoiceTurnOwner = { callId: string; chatId: string; userMessageId: string };
type AdmissionMark = VoiceTurnOwner & { sentFrame: number; ackFrame?: number; deferredProjectContext?: boolean };
type DeliveryMark = { callId: string; userMessageId: string; phase: string; frame: number;
  preparation?: { borrowMs: number; prepareMs: number } };
type ProseWireObservation = {
  identity: VoiceSpeechIdentity;
  started?: true;
  chunked?: true;
  failed?: true;
  /** Start of each spoken word in ms after the first sound, as the player receives it. */
  words?: [number, number][];
};

export const VOICE_PCM_PHASES = [
  'pcm_input_measured', 'pcm_owned_prose_start', 'pcm_owned_prose_chunk',
  'pcm_owned_media_append', 'pcm_owned_non_silent_playback', 'pcm_observer_error', 'pcm_owned_prose_error',
] as const;
type VoicePcmPhase = (typeof VOICE_PCM_PHASES)[number];

type VoiceMilestones = {
  lastVoicedToVerifiedSilenceMs?: number | null;
  lastVoicedToFinalTranscriptMs: number | null;
  lastVoicedToAdmissionMs: number | null;
  lastVoicedToAdmissionAckMs: number | null;
  lastVoicedToProseStartMs: number | null;
  lastVoicedToMatchingAudioBytesMs: number | null;
  lastVoicedToMediaAppendMs?: number | null;
  lastVoicedToMediaPlayingMs?: number | null;
  lastVoicedToPlaybackMs: number;
  lastVoicedToPlaybackEndMs?: number;
};

export interface RealVoicePlayback {
  playQuestion(): Promise<void>;
  playInterruption?(): Promise<void>;
  /** Another utterance in the same call (a follow-up or a question over the answer). Resolves to the audio clock frame it starts at. */
  playClip?(encoded: string): Promise<number>;
  /** Breaks the running call connection the way a lost network does: no goodbye, close code 1006. */
  breakCall?(): boolean;
  snapshot(): {
    /** The audio clock frame now. */
    frame?: number;
    /** Stretches of answer sound heard, gaps under a quarter second joined (frames on the same clock as the input). */
    bursts?: { first: number; last: number }[];
    sampleRate: number; input: Signal | null; output: OutputSignal[];
    inputEndEpochMs?: number;
    turns: { callId: string; messageId: string }[];
    cueSources: { callId: string; source: string }[];
    proseSources: { source: string; identity: VoiceSpeechIdentity; startFrame?: number; bytesFrame?: number; appendFrame?: number }[];
    proseWire?: ProseWireObservation[];
    transcriptFrames?: (VoiceTurnOwner & { frame: number })[];
    verifiedSilenceFrames?: { callId: string; frame: number }[];
    admissionFrames?: AdmissionMark[];
    deliveryFrames?: DeliveryMark[];
    stt: { callId: string; provider: string; model: string }[];
    observerErrorCount: number;
  };
}

const METER_SOURCE = `
registerProcessor('openmates-voice-proof-meter', class extends AudioWorkletProcessor {
  process(inputs) {
    const signal = inputs[0]?.[0];
    if (!signal) return true;
    let energy = 0, first = -1, last = -1;
    for (let i = 0; i < signal.length; i++) {
      const value = signal[i];
      energy += value * value;
      if (Math.abs(value) >= 0.009) {
        if (first < 0) first = i;
        last = i;
      }
    }
    if (first >= 0 && energy / signal.length > 0.000064) {
      this.port.postMessage({ first: currentFrame + first, last: currentFrame + last,
        samples: signal.length });
    }
    return true;
  }
});

`;

/** Both the microphone and playback use the same browser audio sample clock. */
/**
 * `roomNoise` keeps a steady low noise floor on the synthetic microphone before,
 * during and after the utterance, as a real microphone has. The call's end of
 * turn then cannot come from digital silence. Peaks stay below the proof
 * meter's voice threshold, so the measured last voiced sample is unchanged.
 */
export async function installRealVoicePlayback(
  page: Page, utterance: Buffer, interruption?: Buffer, options: { roomNoise?: boolean } = {},
): Promise<void> {
  await page.addInitScript(({ encodedFixture, interruptionFixture, meterSource, roomNoise }) => {
    const decode = (encoded: string) => Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const audio = new AudioContext();
    const silent = audio.createGain();
    silent.gain.value = 0;
    silent.connect(audio.destination);
    let observerErrorCount = 0;
    let input: Signal | null = null;
    const output = new Map<string, OutputSignal>();
    const bursts: { first: number; last: number }[] = [];
    const nativeOutputSet = output.set.bind(output);
    output.set = (key, value) => {
      const open = bursts[bursts.length - 1];
      if (open && value.last - open.last <= audio.sampleRate / 4) open.last = Math.max(open.last, value.last);
      else if (bursts.length < 256) bursts.push({ first: value.last, last: value.last });
      return nativeOutputSet(key, value);
    };
    const cueSources: ReturnType<RealVoicePlayback['snapshot']>['cueSources'] = [];
    const turns: ReturnType<RealVoicePlayback['snapshot']>['turns'] = [];
    const stt: ReturnType<RealVoicePlayback['snapshot']>['stt'] = [];
    const starts = new Map<string, number>();
    const finishedPcmTurns = new Set<string>();
    const wireSamples = new Map<string, { identity: VoiceSpeechIdentity; frame: number } | null>();
    // Keep evidence for the entire allowed realtime track. A Project response
    // can exceed 256 transport chunks even with a short spoken summary.
    const maxObservedAudioChunks = 4096;
    const transcriptFrames: NonNullable<ReturnType<RealVoicePlayback['snapshot']>['transcriptFrames']> = [];
    const admissionFrames: AdmissionMark[] = [];
    const deliveryFrames: DeliveryMark[] = [];
    const verifiedSilenceFrames: { callId: string; frame: number }[] = [];
    const clockFrame = () => Math.round(audio.currentTime * audio.sampleRate);
    const isId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    window.addEventListener('voiceCallTurnDelivery', (event) => {
      const { callId, turnId, phase, preparation } = (event as CustomEvent).detail ?? {};
      if (deliveryFrames.length < 128 && isId(callId) && isId(turnId) &&
          typeof phase === 'string' && /^[a-z_]{1,48}$/.test(phase)) {
        const validTiming = preparation && [preparation.borrowMs, preparation.prepareMs]
          .every(value => Number.isSafeInteger(value) && value >= 0);
        deliveryFrames.push({ callId, userMessageId: turnId, phase, frame: clockFrame(),
          ...(validTiming ? { preparation: { borrowMs: preparation.borrowMs, prepareMs: preparation.prepareMs } } : {}) });
      }
    });
    const appendHashes = new Map<string, Map<string, number>>();
    const proseWire = new Map<string, ProseWireObservation>();
    function observeProse(key: string, identity: VoiceSpeechIdentity, field: 'started' | 'chunked' | 'failed') {
      const prior = proseWire.get(key);
      if (prior) prior[field] = true;
      else if (proseWire.size < 32) proseWire.set(key, { identity, [field]: true });
    }
    let microphone: MediaStreamAudioDestinationNode | null = null;
    let played = false;
    let interrupted = false;

    // Observe samples in the render graph, not play() promises, incoming bytes,
    // a timer, or a playback event with a silent priming buffer.
    // Worklet module requests do not use the page's Playwright route handler.
    const meterUrl = URL.createObjectURL(new Blob([meterSource], { type: 'text/javascript' }));
    const meterReady = audio.audioWorklet.addModule(meterUrl).finally(() => URL.revokeObjectURL(meterUrl));
    void meterReady.catch(() => { observerErrorCount++; });
    const attach = (track: MediaStreamTrack, onSignal: (signal: Signal) => void) => {
      if (track.kind !== 'audio') return;
      void meterReady.then(() => {
        if (track.readyState !== 'live') return;
        const source = audio.createMediaStreamSource(new MediaStream([track]));
        const meter = new AudioWorkletNode(audio, 'openmates-voice-proof-meter');
        meter.port.onmessage = (event: MessageEvent<Signal>) => onSignal(event.data);
        source.connect(meter).connect(silent);
        track.addEventListener('ended', () => {
          meter.port.close();
          meter.disconnect();
          source.disconnect();
        }, { once: true });
      }).catch(() => { observerErrorCount++; });
    };

    // Retain a genuine successful browser permission request and use exactly the
    // checked-in recording for this one synthetic microphone utterance.
    const nativeCapture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!constraints?.audio || constraints.video) return nativeCapture(constraints);
      const permission = await nativeCapture(constraints);
      permission.getAudioTracks().forEach(track => track.stop());
      if (microphone) throw new Error('Voice proof accepts one microphone setup');
      await meterReady;
      await audio.resume();
      microphone = audio.createMediaStreamDestination();
      if (roomNoise) {
        // Deterministic white noise, peak 0.004 (about -53 dBFS RMS): a quiet room.
        const noise = audio.createBuffer(1, audio.sampleRate * 2, audio.sampleRate);
        const samples = noise.getChannelData(0);
        let seed = 0x2f6b1d;
        for (let i = 0; i < samples.length; i++) {
          seed = (seed * 1_103_515_245 + 12_345) >>> 0;
          samples[i] = ((seed / 0xffffffff) * 2 - 1) * 0.004;
        }
        const floor = audio.createBufferSource();
        floor.buffer = noise;
        floor.loop = true;
        floor.connect(microphone);
        floor.start();
      }
      for (const track of microphone.stream.getAudioTracks()) attach(track, (samples) => {
        if (!played || interrupted) return;
        input = input ? { ...input, last: samples.last, samples: input.samples + samples.samples } : samples;
      });
      return microphone.stream;
    };

    const mediaUrls = new WeakMap<MediaSource, string>();
    const sourceOwners = new WeakMap<SourceBuffer, MediaSource>();
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (source) => {
      const url = createObjectURL(source);
      if (source instanceof MediaSource) mediaUrls.set(source, url);
      return url;
    };
    const addSourceBuffer = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (type) {
      const buffer = addSourceBuffer.call(this, type);
      sourceOwners.set(buffer, this);
      return buffer;
    };
    const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
      Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte =>
        byte.toString(16).padStart(2, '0')).join('');
    const pcmTaps = new WeakMap<AudioContext, {
      id: string; destination: MediaStreamAudioDestinationNode; pending: number; since: number;
    }>();
    let pcmTapCount = 0;
    const startBuffer = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when?: number, offset?: number, duration?: number) {
      const buffer = this.buffer;
      const context = this.context;
      if (context instanceof AudioContext && context !== audio && buffer?.sampleRate === 24_000
          && buffer.numberOfChannels === 1 && buffer.length <= 64 * 1024) {
        let tap = pcmTaps.get(context);
        if (!tap) {
          const entry = { id: `pcm-render-${++pcmTapCount}`, destination: context.createMediaStreamDestination(),
            pending: 0, since: clockFrame() };
          tap = entry;
          pcmTaps.set(context, entry);
          for (const track of entry.destination.stream.getAudioTracks()) attach(track, samples => {
            const previous = output.get(entry.id);
            output.set(entry.id, { source: entry.id, since: entry.since, currentTime: context.currentTime,
              first: previous?.first ?? samples.first, last: samples.last,
              samples: (previous?.samples ?? 0) + samples.samples,
              ...(entry.pending === 0 ? { ended: samples.last } : {}) });
          });
        }
        const entry = tap;
        const frame = clockFrame();
        const samples = buffer.getChannelData(0);
        const bytes = new Uint8Array(samples.length * 2);
        const words = new DataView(bytes.buffer);
        for (let index = 0; index < samples.length; index += 1) {
          words.setInt16(index * 2, Math.round(samples[index] * 32768), true);
        }
        this.connect(entry.destination);
        entry.pending += 1;
        const previous = output.get(entry.id);
        if (previous) delete previous.ended;
        this.addEventListener('ended', () => {
          entry.pending -= 1;
          const signal = output.get(entry.id);
          if (entry.pending === 0 && signal) signal.ended = signal.last;
        }, { once: true });
        void digest(bytes).then(hash => {
          const hashes = appendHashes.get(entry.id) ?? new Map<string, number>();
          if (hashes.size >= maxObservedAudioChunks && !hashes.has(hash)) return;
          hashes.set(hash, Math.min(hashes.get(hash) ?? frame, frame));
          appendHashes.set(entry.id, hashes);
        }).catch(() => { observerErrorCount++; });
      }
      if (duration !== undefined) startBuffer.call(this, when, offset, duration);
      else if (offset !== undefined) startBuffer.call(this, when, offset);
      else startBuffer.call(this, when);
    };
    const append = SourceBuffer.prototype.appendBuffer;
    SourceBuffer.prototype.appendBuffer = function (data) {
      const owner = sourceOwners.get(this);
      const url = owner && mediaUrls.get(owner);
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : new Uint8Array(data).slice();
      append.call(this, data);
      if (!url || bytes.byteLength > 128 * 1024) return;
      const frame = clockFrame();
      void digest(bytes).then((hash) => {
        const hashes = appendHashes.get(url) ?? new Map<string, number>();
        if (hashes.size >= maxObservedAudioChunks && !hashes.has(hash)) return;
        hashes.set(hash, Math.min(hashes.get(hash) ?? frame, frame));
        appendHashes.set(url, hashes);
      }).catch(() => { observerErrorCount++; });
    };

    const safePath = (value: string) => {
      const url = new URL(value, window.location.href);
      return url.origin === location.origin && url.pathname.startsWith('/audio/assistant-acknowledgements/')
        ? url.pathname : null;
    };
    let callSocket: WebSocket | null = null;
    const NativeSocket = window.WebSocket;
    window.WebSocket = new Proxy(NativeSocket, { construct(Target, args) {
      const socket: WebSocket = Reflect.construct(Target, args);
      const path = new URL(String(args[0]), location.href).pathname;
      if (path !== '/v1/voice-call' && path !== '/v1/ws') return socket;
      if (path === '/v1/voice-call') callSocket = socket;
      let voiceChatId: string | undefined;
      let voiceCallId: string | undefined;
      const pending = new Map<string, AdmissionMark>();
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        send(data);
        // The timestamps are optional. Leave the actual socket and proof's
        // audio meter alone if this protocol cannot expose a milestone.
        try {
          if (typeof data !== 'string' || data.length > 256 * 1024) return;
          const outgoing = JSON.parse(data);
          if (path === '/v1/voice-call') {
            if (outgoing.type === 'start' && voiceChatId === undefined && isId(outgoing.chat_id)) {
              voiceChatId = outgoing.chat_id;
            }
            if (played && voiceCallId && outgoing.type === 'audio_stream_end' && outgoing.verified_silence === true
                && verifiedSilenceFrames.length < 32) {
              verifiedSilenceFrames.push({ callId: voiceCallId, frame: clockFrame() });
            }
            return;
          }
          if (!played || outgoing.type !== 'chat_turn_admit' || admissionFrames.length >= 32) return;
          const frame = outgoing.payload;
          const request = frame?.inference_request;
          const message = request?.message;
          if (frame?.protocol_version !== 1 || !isId(frame.turn_id) || !isId(frame.chat_id) || !isId(frame.message_id)
            || request?.chat_id !== frame.chat_id || request?.turn_id !== frame.turn_id
            || message?.role !== 'user' || message.voice_mode !== true || !isId(message.voice_call_id)
            || message.message_id !== frame.message_id || message.voice_turn_id !== frame.message_id
            || frame.encrypted_user_message?.client_message_id !== frame.message_id
            || frame.encrypted_user_message?.chat_id !== frame.chat_id
            || typeof frame.encrypted_user_message?.encrypted_content !== 'string') return;
          const mark = { callId: message.voice_call_id, chatId: frame.chat_id,
            userMessageId: frame.message_id, sentFrame: clockFrame(),
            deferredProjectContext: request.client_context_pending === true };
          admissionFrames.push(mark);
          pending.set(frame.turn_id, mark);
        } catch { /* Optional diagnostics. */ }
      };
      socket.addEventListener('message', ({ data }) => {
        if (typeof data !== 'string' || data.length > 256 * 1024) return;
        let event;
        try { event = JSON.parse(data); } catch { return; }
        try {
          if (path === '/v1/voice-call' && event?.type === 'ready' && isId(event.call_id)) {
            voiceCallId ??= event.call_id;
          }
          if (played && path === '/v1/voice-call' && event?.type === 'transcript' && event.final === true
            && event.role === 'user' && voiceChatId && voiceCallId && event.call_id === voiceCallId
            && isId(event.message_id) && transcriptFrames.length < 32
            && (event.chat_id === undefined || event.chat_id === voiceChatId)
            && (event.turn_id === undefined || event.turn_id === event.message_id)) {
            transcriptFrames.push({ callId: voiceCallId, chatId: voiceChatId, userMessageId: event.message_id, frame: clockFrame() });
          }
          if (played && path === '/v1/ws' && event?.type === 'chat_turn_preflight_ack') {
            const ack = event.payload;
            const sent = isId(ack?.turn_id) ? pending.get(ack.turn_id) : undefined;
            if (sent && isId(ack.preflight_id) && ack.state !== 'LEGACY' && !ack.error
              && (ack.chat_id === undefined || ack.chat_id === sent.chatId)
              && (ack.message_id === undefined || ack.message_id === sent.userMessageId)
              && (ack.user_message_id === undefined || ack.user_message_id === sent.userMessageId)) {
              sent.ackFrame ??= clockFrame();
              pending.delete(ack.turn_id);
            }
          }
        } catch { /* Optional diagnostics. */ }
        try {
          if (path === '/v1/voice-call' && event.type === 'ready') {
            stt.push({ callId: event.call_id, provider: event.provider, model: event.model });
          }
          if (path === '/v1/voice-call' && event.type === 'transcript' && event.final && event.role === 'user') {
            turns.push({ callId: event.call_id, messageId: event.message_id });
          }
          if (path === '/v1/voice-call' && event.type === 'voice_feedback' && typeof event.clip?.asset_url === 'string') {
            const source = safePath(event.clip.asset_url);
            if (source) cueSources.push({ callId: event.call_id, source });
          }
          if (path === '/v1/ws' && event.type === 'assistant_speech_acknowledgement' &&
              typeof event.payload?.voice_call_id === 'string' && typeof event.payload?.audio_url === 'string') {
            const source = safePath(event.payload.audio_url);
            if (source) cueSources.push({ callId: event.payload.voice_call_id, source });
          }
          const frame = event.payload;
          const statusError = event.type === 'assistant_speech_status' && frame?.status === 'error';
          if ((!statusError && event.type !== 'assistant_speech_audio') || frame?.kind !== 'voice_prose_turn') return;
          const identity = { callId: frame.voice_call_id, chatId: frame.chat_id,
            messageId: frame.message_id, trackId: frame.segment_id };
          if (path === '/v1/voice-call' && (event.call_id !== voiceCallId ||
              identity.callId !== voiceCallId || identity.chatId !== voiceChatId)) return;
          if (!Object.values(identity).every(id => typeof id === 'string' && id.length > 0 && id.length <= 128)) return;
          const key = JSON.stringify(identity);
          if (frame.phase === 'end' && frame.mime_type === 'audio/pcm'
              && starts.has(key) && finishedPcmTurns.size < 32) finishedPcmTurns.add(key);
          if (statusError || frame.phase === 'error') observeProse(key, identity, 'failed');
          if (statusError) return;
          if (frame.phase === 'words' && Array.isArray(frame.word_starts)) {
            const entry = proseWire.get(key);
            if (entry && (entry.words?.length ?? 0) < 512) entry.words = [...(entry.words ?? []), ...frame.word_starts];
          }
          if (frame.phase === 'start') {
            observeProse(key, identity, 'started');
            if (!starts.has(key)) starts.set(key, clockFrame());
          }
          if (frame.phase === 'chunk' && typeof frame.audio_data === 'string' && frame.audio_data.length > 0) {
            // The exact session's server relay validates each non-empty audio frame.
            observeProse(key, identity, 'chunked');
          }
          if (frame.phase === 'chunk' && starts.has(key) && typeof frame.audio_data === 'string') {
            const bytes = decode(frame.audio_data);
            if (!bytes.byteLength) return;
            const arrival = clockFrame();
            void digest(bytes).then((hash) => {
              const earlier = wireSamples.get(hash);
              if (earlier === null || earlier && JSON.stringify(earlier.identity) !== key) wireSamples.set(hash, null);
              else if (earlier || wireSamples.size < maxObservedAudioChunks) {
                wireSamples.set(hash, { identity, frame: Math.min(earlier?.frame ?? arrival, arrival) });
              }
            }).catch(() => { observerErrorCount++; });
          }
        } catch { observerErrorCount++; }
      });
      return socket;
    } });

    const media = new WeakSet<HTMLAudioElement>();
    const nativePlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement && !media.has(this)) {
        media.add(this);
        let activeSource: string | null = null;
        let activeCapture: MediaStream | null = null;
        let since = 0;
        this.addEventListener('playing', () => {
          const url = this.currentSrc;
          const source = url.startsWith('blob:') ? url : safePath(url);
          if (!source || activeSource === source) return;
          activeCapture?.getAudioTracks().forEach((track) => track.stop());
          activeSource = source;
          since = clockFrame();
          // The app reuses its primed Audio element, so capture the currently
          // playing MediaSource instead of keeping the silent priming track.
          try {
            activeCapture = (this as HTMLAudioElement & { captureStream(): MediaStream }).captureStream();
            const inspect = (track: MediaStreamTrack) => attach(track, (samples) => {
              if (activeSource !== source || samples.last < since || this.muted || this.volume === 0 || this.paused) return;
              const previous = output.get(source);
              output.set(source, { source, since, currentTime: this.currentTime,
                first: previous?.first ?? Math.max(samples.first, since), last: samples.last,
                samples: (previous?.samples ?? 0) + samples.samples });
            });
            activeCapture.getAudioTracks().forEach(inspect);
            activeCapture.addEventListener('addtrack', (event) => inspect(event.track));
          } catch { observerErrorCount++; }
        });
        this.addEventListener('ended', () => {
          const observed = activeSource && output.get(activeSource);
          if (observed) observed.ended = clockFrame();
        }, { capture: true });
      }
      return nativePlay.call(this);
    };

    async function playSyntheticSpeech(fixture: string, isInterruption: boolean) {
        if (!microphone || played !== isInterruption || interrupted || audio.state !== 'running') {
          throw new Error('Microphone is not ready for this utterance');
        }
        const clip = audio.createBufferSource();
        clip.buffer = await audio.decodeAudioData(decode(fixture).buffer);
        clip.connect(microphone);
        // Include the approved synthetic utterance in the proof video only.
        clip.connect(audio.destination);
        played = true;
        interrupted = isInterruption;
        clip.start();
    }

    async function playFollowUp(fixture: string) {
      if (!microphone || audio.state !== 'running') throw new Error('Microphone is not ready for this utterance');
      const clip = audio.createBufferSource();
      clip.buffer = await audio.decodeAudioData(decode(fixture).buffer);
      clip.connect(microphone);
      clip.connect(audio.destination);
      played = true;
      interrupted = false;
      clip.start();
      return clockFrame();
    }

    const probe: RealVoicePlayback = {
      playClip: playFollowUp,
      breakCall() {
        if (callSocket?.readyState !== NativeSocket.OPEN) return false;
        callSocket.dispatchEvent(new CloseEvent('close', { code: 1006, wasClean: false }));
        return true;
      },
      playQuestion: () => playSyntheticSpeech(encodedFixture, false),
      ...(interruptionFixture ? { playInterruption: () => playSyntheticSpeech(interruptionFixture, true) } : {}),
      snapshot() {
        const proseSources: ReturnType<RealVoicePlayback['snapshot']>['proseSources'] = [];
        const pcmPlaybackStillOpen = new Set<string>();
        for (const [source, hashes] of appendHashes) {
          const linked = [...hashes.keys()].map(hash => wireSamples.get(hash));
          const first = linked.find(value => value !== undefined);
          if (first) {
            const key = JSON.stringify(first.identity);
            const matched = linked.filter(value => value && JSON.stringify(value.identity) === key);
            if (matched.length === linked.length) {
              proseSources.push({ source, identity: first.identity, startFrame: starts.get(key),
                bytesFrame: Math.min(...matched.map(value => value!.frame)), appendFrame: Math.min(...hashes.values()) });
              if (source.startsWith('pcm-render-') && !finishedPcmTurns.has(key)) pcmPlaybackStillOpen.add(source);
            }
          }
        }
        const inputEndEpochMs = input === null ? undefined : Math.round(performance.timeOrigin + performance.now()
          - (clockFrame() - input.last) * 1000 / audio.sampleRate);
        const observedOutput = [...output.values()].map(segment => pcmPlaybackStillOpen.has(segment.source)
          ? { ...segment, ended: undefined } : segment);
        return { frame: clockFrame(), bursts: bursts.map(burst => ({ ...burst })), sampleRate: audio.sampleRate, input, inputEndEpochMs, output: observedOutput, turns, cueSources,
          proseSources, proseWire: [...proseWire.values()], transcriptFrames, admissionFrames, deliveryFrames, verifiedSilenceFrames,
          stt, observerErrorCount };
      },
    };
    Object.assign(window, { __omRealVoicePlayback: probe });
  }, { encodedFixture: utterance.toString('base64'), interruptionFixture: interruption?.toString('base64'), meterSource: METER_SOURCE,
    roomNoise: options.roomNoise === true });
}

/** Fixed receipt labels only. This diagnosis does not certify or alter playback proof. */
export function voicePcmProgress(
  proof: ReturnType<RealVoicePlayback['snapshot']>,
  owner: Pick<VoiceSpeechIdentity, 'callId' | 'chatId' | 'messageId'>,
): VoicePcmPhase[] {
  const owns = (identity: VoiceSpeechIdentity) =>
    identity.callId === owner.callId && identity.chatId === owner.chatId && identity.messageId === owner.messageId;
  const wire = proof.proseWire?.filter(item => owns(item.identity)) ?? [];
  const sources = new Set(proof.proseSources.filter(item => owns(item.identity)).map(item => item.source));
  const phases: VoicePcmPhase[] = [];
  if (proof.input && proof.input.samples >= proof.sampleRate * 0.12) phases.push('pcm_input_measured');
  if (wire.some(item => item.started)) phases.push('pcm_owned_prose_start');
  if (wire.some(item => item.chunked)) phases.push('pcm_owned_prose_chunk');
  if (sources.size) phases.push('pcm_owned_media_append');
  if (proof.output.some(span => sources.has(span.source)
    && span.samples >= proof.sampleRate * 0.018 && span.currentTime > 0)) phases.push('pcm_owned_non_silent_playback');
  if (proof.observerErrorCount > 0) phases.push('pcm_observer_error');
  if (wire.some(item => item.failed)) phases.push('pcm_owned_prose_error');
  return phases;
}

export function qualifiedVoiceTiming(
  proof: Awaited<ReturnType<RealVoicePlayback['snapshot']>>,
  owner: { callId: string; chatId: string; messageId: string; userMessageId?: string },
): { cueMs: number | null; substantiveMs: number; sampleRate: number; milestones: VoiceMilestones } | null {
  if (proof.observerErrorCount || !proof.input || proof.input.samples < proof.sampleRate * 0.12) return null;
  const inputEnd = proof.input.last;
  const heard = proof.output.filter(span =>
    span.first >= inputEnd && span.samples >= proof.sampleRate * 0.018 && span.currentTime > 0);
  const matches = proof.proseSources.filter(({ identity }) =>
    identity.callId === owner.callId && identity.chatId === owner.chatId && identity.messageId === owner.messageId);
  const substantive = heard.filter(span => matches.some(({ source }) => source === span.source));
  if (substantive.length !== 1) return null;
  const cues = heard.filter(span => proof.cueSources.some(({ source, callId }) =>
    source === span.source && callId === owner.callId));
  const ms = (frame: number) => Math.round((frame - inputEnd) * 1000 / proof.sampleRate);
  const ownsTurn = (turn: VoiceTurnOwner) => owner.callId === turn.callId && owner.chatId === turn.chatId
    && owner.userMessageId === turn.userMessageId;
  const earliest = (frames: (number | undefined)[]) => {
    const valid = frames.filter((frame): frame is number => typeof frame === 'number'
      && Number.isSafeInteger(frame) && frame >= inputEnd);
    return valid.length ? ms(Math.min(...valid)) : null;
  };
  const admission = proof.admissionFrames?.filter(ownsTurn) ?? [];
  const playback = substantive[0];
  const tracks = matches.filter(({ source }) => source === playback.source);
  const track = tracks.length === 1 ? tracks[0] : undefined;
  const playbackMs = ms(playback.first);
  return {
    cueMs: cues.length ? ms(Math.min(...cues.map(span => span.first))) : null,
    substantiveMs: playbackMs, sampleRate: proof.sampleRate,
    milestones: {
      ...(proof.verifiedSilenceFrames ? { lastVoicedToVerifiedSilenceMs: earliest(proof.verifiedSilenceFrames
        .filter(row => row.callId === owner.callId).map(row => row.frame)) } : {}),
      lastVoicedToFinalTranscriptMs: earliest((proof.transcriptFrames ?? []).filter(ownsTurn).map(row => row.frame)),
      lastVoicedToAdmissionMs: earliest(admission.map(row => row.sentFrame)),
      lastVoicedToAdmissionAckMs: earliest(admission.map(row =>
        typeof row.ackFrame === 'number' && row.sentFrame >= inputEnd && row.ackFrame >= row.sentFrame
          ? row.ackFrame : undefined)),
      lastVoicedToProseStartMs: earliest([track?.startFrame]),
      lastVoicedToMatchingAudioBytesMs: earliest([track?.bytesFrame]),
      ...(track?.appendFrame === undefined ? {} : {
        lastVoicedToMediaAppendMs: earliest([track.appendFrame]),
        lastVoicedToMediaPlayingMs: earliest([playback.since]),
      }),
      lastVoicedToPlaybackMs: playbackMs,
      ...(playback.ended === undefined ? {} : { lastVoicedToPlaybackEndMs: ms(playback.ended) }),
    },
  };
}
