/**
 * Tells the call's own voice in the microphone from somebody speaking.
 *
 * A phone's microphone hears its loudspeaker. Browsers are asked to cancel that echo, but on a phone's
 * speaker part of it often remains, and it is speech: the speech detector opens the microphone, the
 * words are recognised, and the call ends up answering itself. What is played is known here to the
 * sample, so the loudness of the microphone can be compared with it: an echo is the same curve, later and
 * quieter. Delay and strength are learned from the curves themselves and kept for the call. Somebody
 * speaking over the voice is louder than the echo that is expected at that moment.
 * Only loudness is measured; no sound is kept, and nothing leaves the device.
 */

/** Loudness of the played sound is kept in steps of this length. */
const STEP_S = 0.005;
/** What was played is remembered this long: the longest delay plus the compared stretch. */
const KEEP_S = 3;
const MAX_DELAY_S = 0.6;
const DELAY_STEP_S = 0.01;
/** Microphone pieces (about 43 ms each) that are compared: about 0.7 s. */
const COMPARED = 16;
/** From here on the two curves are the same sound. */
const SAME = 0.85;
/** A piece this much louder than its expected echo is somebody else. */
const LOUDER = 1.8;
/** Quieter than this is no speech (linear RMS). */
const AUDIBLE = 0.004;
/** So many of the last pieces must be louder before the voice counts as interrupted. */
const NEEDED = 3;
const OF_LAST = 4;
/** Or: over this many pieces (about 0.25 s) the microphone holds this much more energy than the echo would bring. */
const SUMMED = 6;
const MORE_ENERGY = 2.5;
/** Once somebody speaks over the voice, they go on speaking across pauses of this length. */
const SPEAKER_KEEPS_S = 0.6;
/** Sound played for this long without an echo being found: this device has none. */
const SEARCH_S = 1.5;
/** The room answers a little after the direct sound. */
const ROOM_S = 0.08;

interface Played { start: number; levels: Float32Array }
interface Heard { end: number; seconds: number; level: number }

function rms(samples: Float32Array, from = 0, to = samples.length): number {
  let sum = 0;
  for (let index = from; index < to; index += 1) sum += samples[index] * samples[index];
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

export class VoiceCallOwnVoice {
  private played: Played[] = [];
  private heard: Heard[] = [];
  private echo: { delay: number; strength: number } | null = null;
  private playedSeconds = 0;
  private louder: boolean[] = [];
  private speakerUntil = 0;

  /** Sound that will be played from `start` on (audio clock, seconds). */
  play(samples: Float32Array, sampleRate: number, start: number): void {
    const step = Math.round(STEP_S * sampleRate);
    const levels = new Float32Array(Math.ceil(samples.length / step));
    for (let index = 0; index < levels.length; index += 1) {
      levels[index] = rms(samples, index * step, Math.min(samples.length, (index + 1) * step));
    }
    this.played.push({ start, levels });
  }

  /** The playback was stopped at `at`: what was planned after it is not heard. */
  cut(at: number): void {
    this.played = this.played.filter((piece) => piece.start < at).map((piece) => ({
      start: piece.start, levels: piece.levels.slice(0, Math.ceil((at - piece.start) / STEP_S)),
    }));
  }

  /** One piece of the microphone that ended at `end`. True: nothing but the call's own voice. */
  isOwn(samples: Float32Array, sampleRate: number, end: number): boolean {
    const seconds = samples.length / sampleRate;
    const level = rms(samples);
    this.heard.push({ end, seconds, level });
    if (this.heard.length > COMPARED) this.heard.shift();
    this.played = this.played.filter((piece) => piece.start + piece.levels.length * STEP_S > end - KEEP_S);
    if (this.loudest(end - MAX_DELAY_S - ROOM_S - seconds, end) < AUDIBLE) {
      this.louder = [];
      this.speakerUntil = 0;
      return false;
    }
    if (this.levelAt(end - seconds, end) >= AUDIBLE) this.playedSeconds += seconds;
    this.learn();
    if (level < AUDIBLE) return this.judge(false, end);
    // Until the echo is known, what comes in during the first moments of the first answer is taken for it.
    if (!this.echo) return this.playedSeconds < SEARCH_S;
    const { delay, strength } = this.echo;
    const expected = this.loudest(end - seconds - delay - ROOM_S, end - delay + DELAY_STEP_S * 2, seconds) * strength;
    if (this.energyBeyond(delay, strength) > MORE_ENERGY) this.speakerUntil = end + SPEAKER_KEEPS_S;
    return this.judge(level > Math.max(AUDIBLE, expected * LOUDER), end);
  }

  /** How many times the energy of the expected echo came in lately. */
  private energyBeyond(delay: number, strength: number): number {
    const last = this.heard.slice(-SUMMED);
    if (last.length < SUMMED) return 0;
    let came = 0;
    let expected = 0;
    for (const { end, seconds, level } of last) {
      came += level ** 2;
      // The delay is known to a few hundredths of a second: take the louder neighbour.
      expected += (strength * Math.max(...[-0.02, 0, 0.02].map((near) => this.levelAt(end - seconds - delay - near, end - delay - near)))) ** 2;
    }
    return came / Math.max(expected, SUMMED * AUDIBLE ** 2);
  }

  private judge(louder: boolean, end: number): boolean {
    this.louder.push(louder);
    if (this.louder.length > OF_LAST) this.louder.shift();
    if (this.louder.filter(Boolean).length >= NEEDED) this.speakerUntil = end + SPEAKER_KEEPS_S;
    return end >= this.speakerUntil;
  }

  /** Looks for the delay at which the microphone follows the played sound. */
  private learn(): void {
    if (this.heard.length < COMPARED) return;
    const mic = this.heard.map((piece) => piece.level);
    if (Math.max(...mic) < AUDIBLE) return;
    let best = { same: 0, delay: 0, strength: 0 };
    for (let delay = 0; delay <= MAX_DELAY_S; delay += DELAY_STEP_S) {
      const out = this.heard.map((piece) => this.levelAt(piece.end - piece.seconds - delay, piece.end - delay));
      const same = likeness(mic, out);
      if (same > best.same) {
        let both = 0;
        let alone = 0;
        out.forEach((value, index) => { both += value * mic[index]; alone += value * value; });
        best = { same, delay, strength: both / alone };
      }
    }
    if (best.same >= SAME) this.echo = { delay: best.delay, strength: best.strength };
  }

  /** Loudness of the played sound between two moments. */
  private levelAt(from: number, to: number): number {
    let sum = 0;
    for (const { start, levels } of this.played) {
      const first = Math.max(0, Math.round((from - start) / STEP_S));
      const last = Math.min(levels.length, Math.round((to - start) / STEP_S));
      for (let index = first; index < last; index += 1) sum += levels[index] * levels[index];
    }
    return Math.sqrt(sum / Math.max(1, Math.round((to - from) / STEP_S)));
  }

  private loudest(from: number, to: number, seconds = 0.04): number {
    let most = 0;
    for (let at = from; at + seconds <= to + STEP_S; at += DELAY_STEP_S) most = Math.max(most, this.levelAt(at, at + seconds));
    return most;
  }
}

/** Pearson correlation: 1 when one curve is the other one, louder or quieter. */
function likeness(a: number[], b: number[]): number {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let index = 0; index < a.length; index += 1) {
    ab += (a[index] - ma) * (b[index] - mb);
    aa += (a[index] - ma) ** 2;
    bb += (b[index] - mb) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}
