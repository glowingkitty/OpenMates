/** Ten short everyday questions as synthetic speech, and how one spoken answer to them is measured. */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
import type { Page } from '@playwright/test';
import type { RealVoicePlayback } from './real-voice-playback';

const { expect } = require('./cookie-audit');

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
// `quiet`: the pause was noticed. `stt`: the words are final. `admitted`: the browser has handed the question over.
// `early`: the answer was already being written when the words became final; missing when it was not.
// `text`: the first sentence goes to the voice service. `pcm`: its first sound is back on the server.
export const ENGINE_STEPS = { stt: 'voice_stt_final_ready', decided: 'voice_direct_decided', clause: 'voice_direct_first_clause',
  checked: 'voice_direct_first_clause_allowed', early: 'voice_direct_early_reused', prep: 'voice_direct_prepared', text: 'voice_tts_first_text', pcm: 'voice_tts_first_provider_pcm' };
/** The call model handed the request over: with its own sentence, or with the app's ready-made one (`made`). */
export const HANDOVER_STEPS = { hands: 'voice_direct_model_hands_over', made: 'voice_direct_ready_made' };
export const ORDINARY_STEPS = { quiet: 'voice_local_endpoint', stt: 'voice_stt_final_ready', admitted: 'voice_call_scope_admitted',
  opening: 'voice_call_opening_enqueued', text: 'voice_tts_first_text', pcm: 'voice_tts_first_provider_pcm' };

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
  const paragraph = await page.getByTestId('tl-conversation-answer').last().locator('p').first().textContent().catch(() => null);
  const openingWords = paragraph?.trim().split(/\n\s*\n/)[0].split(/\s+/).length ?? 0;
  const start = spoken?.find(([word]) => word === openingWords)?.[1];
  if (start === undefined || !openingWords || synthesized === null) return null;
  return Math.max(firstSound + start - (spoken?.[0]?.[1] ?? 0), synthesized);
}

/** Save that the voice notice was read, so the first call starts without it. */
export async function acceptVoiceNotice(page: Page, api: string): Promise<void> {
  const saved = await page.evaluate(async (api: string) => (await fetch(api + '/v1/settings/voice-processing-ack', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 3 }),
  })).ok, api);
  expect(saved).toBe(true);
}

export async function openStartPage(page: Page, app: string): Promise<void> {
  await page.goto(app + '/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('tl-mic')).toBeVisible({ timeout: 45_000 });
}

export async function startSpokenCall(page: Page): Promise<void> {
  await page.getByTestId('tl-mic').click();
  await expect(page.getByTestId('tl-call-bar')).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
  await expect(page.getByTestId('tl-call-line')).toContainText('Listening', { timeout: 20_000 });
}

/** Open the conversation above the running call and look for the expected words on both sides. */
export async function conversationShows(page: Page, question: { heard: RegExp; answer: RegExp }): Promise<boolean> {
  await page.getByTestId('tl-call-grab').click();
  const shown = async (id: string, words: RegExp) => expect(page.getByTestId(id).filter({ hasText: words }).first())
    .toBeVisible({ timeout: 30_000 }).then(() => true, () => false);
  return await shown('tl-conversation-answer', question.answer) && shown('tl-conversation-user', question.heard);
}

export async function hangUp(page: Page, timeout: number): Promise<void> {
  await page.getByTestId('tl-call-end').click({ timeout });
}

/**
 * What the server holds of one turn. 0: exactly this encrypted question and its one answer.
 * 1: the request failed. 2: no question. 3: no answer. 4: a further answer. 7: a further question.
 * 5: another message in the answer's place. 6: text that is not encrypted. The chat may hold earlier turns.
 */
export async function storedState(page: Page, api: string, chatId: string, turn: string[]): Promise<number> {
  return page.evaluate(async ({ api, chatId, turn }) => {
    const query = new URLSearchParams({ direction: 'latest', limit: '20', respect_compression_boundary: 'false' });
    const response = await fetch(api + '/v1/chats/' + encodeURIComponent(chatId) + '/messages/window?' + query,
      { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return 1;
    const rows = ((await response.json()).messages as Record<string, unknown>[]).filter(row => row.role === 'user' || row.role === 'assistant');
    const asked = rows.findIndex(row => row.message_id === turn[0]);
    const newestFirst = asked >= 0 && rows[asked - 1]?.message_id === turn[1];
    const last = newestFirst ? rows.slice(0, asked + 1).reverse() : rows.slice(asked);
    if (asked < 0) return 2;
    if (last.length < 2) return 3;
    if (last.length > 2) return last.slice(2).some(row => row.role === 'user') ? 7 : 4;
    if (last[1].message_id !== turn[1] || last[1].role !== 'assistant') return 5;
    return last.every(row => typeof row.encrypted_content === 'string' && row.encrypted_content.length > 24
      && typeof row.content !== 'string') ? 0 : 6;
  }, { api, chatId, turn });
}

/** How often the main answer of this turn was charged. */
export async function answerCharges(page: Page, api: string, chatId: string, turn: string[]): Promise<number> {
  return page.evaluate(async ({ api, chatId, turn }) => {
    const response = await fetch(api + '/v1/settings/usage/chat-entries?chat_id=' + encodeURIComponent(chatId),
      { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return -1;
    return ((await response.json()).entries as Record<string, unknown>[]).filter(entry =>
      entry.app_id === 'ai' && entry.skill_id === 'ask' && turn.includes(String(entry.message_id))).length;
  }, { api, chatId, turn });
}
