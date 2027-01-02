import { describe, expect, it } from 'vitest';
import { VoiceCallOwnVoice } from '../voiceCallOwnVoice';

const RATE = 16_000;
const PIECE = 683;

/** Noise in syllables of changing loudness and length, with pauses: the curve of speech, no voice. */
function speech(seconds: number, seed: number, loudness: number): Float32Array {
  let state = seed;
  const random = () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648; };
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let at = 0; at < samples.length;) {
    const length = Math.round((0.08 + random() * 0.2) * RATE);
    const level = random() < 0.25 ? 0 : loudness * (0.3 + random());
    for (let i = 0; i < length && at < samples.length; i++, at++) samples[at] = level * Math.sin(Math.PI * i / length) * (random() * 2 - 1);
  }
  return samples;
}

/** What the microphone hears of `voice`, played from `startsAt`, and of a person from `personAt`. */
function call(options: { gain: number; delay: number; person?: number; personAt?: number }) {
  const voice = speech(8, 7, 0.2);
  const person = speech(2, 99, options.person ?? 0);
  const startsAt = 1;
  const mic = new Float32Array(11 * RATE);
  for (let i = 0; i < voice.length; i++) mic[i + Math.round((startsAt + options.delay) * RATE)] += voice[i] * options.gain;
  if (options.personAt) for (let i = 0; i < person.length; i++) mic[i + Math.round(options.personAt * RATE)] += person[i];
  const own = new VoiceCallOwnVoice();
  own.play(voice, RATE, startsAt);
  const pieces: { end: number; loud: boolean; own: boolean }[] = [];
  for (let at = PIECE; at <= mic.length; at += PIECE) {
    const piece = mic.slice(at - PIECE, at);
    const loud = Math.sqrt(piece.reduce((sum, value) => sum + value * value, 0) / PIECE) > 0.006;
    pieces.push({ end: at / RATE, loud, own: own.isOwn(piece, RATE, at / RATE) });
  }
  return pieces;
}

describe('VoiceCallOwnVoice', () => {
  // contract-test: supporting surface=gui.web assertions=video-call.audio.intentional-interruption
  it.each([[0.35, 0.15], [0.35, 0.05], [0.8, 0.3], [0.1, 0.15]])('takes the echo (strength %s, delay %s s) for its own voice', (gain, delay) => {
    const loud = call({ gain, delay }).filter((piece) => piece.loud);
    expect(loud.length).toBeGreaterThan(30);
    expect(loud.filter((piece) => !piece.own)).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=video-call.audio.intentional-interruption
  it.each([[0.35, 0.3], [0.1, 0.15], [0, 0.15]])('notices a person over the voice (echo %s)', (gain, person) => {
    const pieces = call({ gain, delay: 0.15, person, personAt: 5 });
    const noticed = pieces.find((piece) => piece.end > 5 && !piece.own);
    expect(noticed!.end - 5).toBeLessThan(0.8);
  });

  // contract-test: supporting surface=gui.web assertions=video-call.audio.intentional-interruption
  it('leaves everything to the speech detector while nothing is played', () => {
    const own = new VoiceCallOwnVoice();
    expect(own.isOwn(speech(0.05, 3, 0.3), RATE, 1)).toBe(false);
    own.play(speech(4, 7, 0.2), RATE, 1);
    own.cut(1.1);
    expect(own.isOwn(speech(0.05, 3, 0.3), RATE, 2.5)).toBe(false);
  });
});
