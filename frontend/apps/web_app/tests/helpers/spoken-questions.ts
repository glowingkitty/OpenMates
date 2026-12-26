/** Ten short everyday questions as synthetic speech, and how one spoken answer to them is measured. */
import type { Page } from '@playwright/test';
import type { RealVoicePlayback } from './real-voice-playback';

export const SPOKEN_QUESTIONS: { heard: RegExp; answer: RegExp }[] = [
  { heard: /herbs/i, answer: /mint|parsley|chives|lemon balm|coriander|cilantro/i },
  { heard: /wine/i, answer: /salt|cold|blot|vinegar|soda|peroxide/i },
  { heard: /sky/i, answer: /scatter|blue|wavelength/i },
  { heard: /rice/i, answer: /cup|water/i },
  { heard: /neck/i, answer: /shoulder|ear|chin|tilt/i },
  { heard: /tea/i, answer: /minute/i },
  { heard: /everest/i, answer: /8[,. ]?84[89]|29[,. ]?03\d|meters|metres/i },
  { heard: /einstein/i, answer: /1879/i },
  { heard: /eggs|yolk/i, answer: /minute/i },
  { heard: /mushroom/i, answer: /pasta|mushroom/i },
];
// Server steps kept per call, at most nine values each: the receipt admits 192 in all.
export const ENGINE_STEPS = { stt: 'voice_stt_final_ready', decided: 'voice_direct_decided', words: 'voice_direct_first_clause',
  checked: 'voice_direct_first_clause_allowed', sound: 'voice_tts_first_byte' };
export const ORDINARY_STEPS = { stt: 'voice_stt_final_ready', opening: 'voice_call_opening_enqueued', words: 'stream_first_chunk',
  second: 'voice_tts_second_text', sound: 'voice_tts_first_byte' };

/** Why the engine left a turn to the ordinary path. */
export const STEPPED_ASIDE = /^voice_direct_(not_|other_|history_|too_late|dropped|never|track|unsaved|worker|first_clause_withheld)/;

/**
 * First word of the real answer on the ordinary path. A drafted opening is its own first paragraph in the
 * same sound, so the answer starts with the first word after it, and never before that text was synthesized.
 * Null when the word times are missing: an opening is never reported as the answer.
 */
export async function mainAnswerMs(page: Page, snapshot: Awaited<ReturnType<RealVoicePlayback['snapshot']>>, owner: { callId: string; messageId: string }, firstSound: number,
  synthesized: number | null, opening: boolean): Promise<number | null> {
  if (!opening) return firstSound;
  const spoken = snapshot.proseWire?.find(item =>
    item.identity.callId === owner.callId && item.identity.messageId === owner.messageId)?.words;
  const paragraph = await page.getByTestId('message-assistant').last().locator('p').first().textContent().catch(() => null);
  const openingWords = paragraph?.trim().split(/\s+/).length ?? 0;
  const start = spoken?.find(([word]) => word === openingWords)?.[1];
  if (start === undefined || !openingWords || synthesized === null) return null;
  return Math.max(firstSound + start - (spoken?.[0]?.[1] ?? 0), synthesized);
}
