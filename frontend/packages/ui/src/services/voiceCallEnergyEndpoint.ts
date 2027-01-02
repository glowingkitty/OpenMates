/**
 * Energy endpoint for calls whose local speech model is unavailable.
 *
 * A real microphone never delivers digital zero between words, so the quiet
 * decision compares each chunk's RMS level with an adaptive noise floor: the
 * floor follows quiet input quickly and drifts up slowly, so steady room noise,
 * fans or a TV become the new floor instead of counting as speech forever.
 * PCM is only measured here; nothing is stored or sent.
 */

/** Absolute levels (linear RMS, full scale 1.0). */
const MIN_SPEECH_RMS = 0.006; // about -44 dBFS: quieter input is never speech
const MIN_QUIET_RMS = 0.0035; // about -49 dBFS: always quiet
const SPEECH_OVER_FLOOR = 2.5; // +8 dB above the floor starts speech
const QUIET_OVER_FLOOR = 1.6; // under +4 dB counts as quiet (hysteresis)
const INITIAL_FLOOR_CAP = 0.01;
const FLOOR_FALL = 0.3; // per chunk, towards quieter input
const FLOOR_RISE = 0.004; // per chunk (~43 ms): about 10 s to adopt a louder room

export type EnergyDecision = 'speech' | 'quiet' | 'hold';

export interface EnergyEndpointOptions {
  /** Quiet that ends an open stream (samples). */
  quietTailSamples: number;
  /** Speech-led input without a quiet tail after which the turn ends anyway (samples). */
  maxTurnSamples: number;
}

export class VoiceCallEnergyEndpoint {
  private floor: number | null = null;
  private quietSamples = 0;
  private turnSamples = 0;
  private speaking = false;

  constructor(private readonly options: EnergyEndpointOptions) {}

  /** Classifies one chunk and returns whether it ends the current turn. */
  push(pcm: Float32Array): { decision: EnergyDecision; endTurn: boolean } {
    const level = rms(pcm);
    // The first chunk seeds the floor, capped so a call that starts mid-word
    // still learns the room from the pauses between words.
    const floor = this.floor ?? Math.min(level, INITIAL_FLOOR_CAP);
    const speechAt = Math.max(MIN_SPEECH_RMS, floor * SPEECH_OVER_FLOOR);
    const quietAt = Math.max(MIN_QUIET_RMS, floor * QUIET_OVER_FLOOR);
    const decision: EnergyDecision = level >= speechAt ? 'speech' : level < quietAt ? 'quiet' : 'hold';
    // Speech never raises the floor; everything else moves it.
    if (decision !== 'speech') {
      this.floor = level < floor ? floor + (level - floor) * FLOOR_FALL : floor + (level - floor) * FLOOR_RISE;
    } else if (this.floor === null) {
      this.floor = floor;
    }
    const samples = pcm.length;
    if (decision === 'speech') {
      this.speaking = true;
      this.quietSamples = 0;
    } else if (decision === 'quiet') {
      this.quietSamples += samples;
    }
    if (this.speaking) this.turnSamples += samples;
    const endTurn = this.quietSamples >= this.options.quietTailSamples
      || this.turnSamples >= this.options.maxTurnSamples;
    if (endTurn) this.resetTurn();
    return { decision, endTurn };
  }

  /** Keeps the learned noise floor; forgets the current utterance. */
  resetTurn(): void {
    this.quietSamples = 0;
    this.turnSamples = 0;
    this.speaking = false;
  }

  get noiseFloor(): number | null {
    return this.floor;
  }
}

function rms(pcm: Float32Array): number {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  return Math.sqrt(sum / pcm.length);
}
