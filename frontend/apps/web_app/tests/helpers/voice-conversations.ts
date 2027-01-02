/**
 * Whole conversations in one voice call on the voice engine, in real synthetic audio with the real models:
 * follow-ups in two languages, talking over the answer, mute, and a bad connection. Every scene is a call
 * of its own; a failed scene is reported at the end and the next one still runs. The record of every turn
 * (synthetic question, what was heard, the answer, timings, storage and charges) is attached also when scenes fail.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import { installRealVoicePlayback, qualifiedVoiceTiming, type RealVoicePlayback } from './real-voice-playback';
import { installProofAudio } from './proof-audio';
import {
  acceptVoiceNotice, answerCharges, HANDOVER_STEPS, hangUp, mainAnswerMs, openStartPage, startSpokenCall, STEPPED_ASIDE, storedState,
} from './spoken-questions';

const { expect } = require('./cookie-audit');
const { createIsolatedBrowserContext, loginToTestAccount } = require('./chat-test-helpers');

const ROOT = path.resolve(__dirname, '../../../../..');
type Snap = ReturnType<RealVoicePlayback['snapshot']>;
type Clip = { id: string; text: string; file: string };

export type TurnRow = {
  scene: string; turn: number; question: string; heard: string; answer: string;
  /** Ms from the last voiced sample of the question to the first sound of the answer (any answer sound). */
  firstSoundMs: number | null;
  /** The same up to the first sound of the answer's own speech, when the probe can tell it from a cue. */
  substantiveMs: number | null;
  /** storedState: 0 is exactly this encrypted question and its one answer; -1 not checked. */
  stored: number;
  /** answerCharges for the turn; -1 not checked. */
  charges: number;
  /** Who answered: the voice engine, the engine with a larger model after it, or the ordinary path. */
  path?: 'engine' | 'handed over' | 'ordinary';
  /** Why the engine left the turn to the ordinary path. */
  left?: string | null;
  /** Ms from the last voiced sample to the first word of the real answer, without a sentence that repeats the question or hands it over. */
  answerMs?: number | null;
  /** What the server noted about the turn, in ms after the last voiced sample. */
  marks?: Record<string, number>;
  /** 1: heard right. 2: answer on topic. 4: stored once. 8: charged once. */
  ok: number;
};

export type ConversationEnv = {
  browser: Browser; testInfo: TestInfo; app: string; api: string; commit: string; state: unknown;
  saveModel: (page: Page) => Promise<void>;
  /** The server's timeline of one turn. */
  marks: (page: Page, userMessageId: string) => Promise<Record<string, number> | null>;
  record: (name: string, value: number | null) => void;
};

const turnClip = (id: string): Clip => {
  const set = JSON.parse(readFileSync(path.join(ROOT, 'scripts/fixtures/conversation-turns/turns.json'), 'utf8')).turns as { id: string; text: string }[];
  return { id, text: set.find(row => row.id === id)?.text ?? id, file: path.join(ROOT, `scripts/fixtures/conversation-turns/${id}.flac`) };
};
const qualityClip = (id: string): Clip => {
  const set = JSON.parse(readFileSync(path.join(ROOT, 'scripts/fixtures/quality-questions/questions.json'), 'utf8')).questions as { id: string; turns: string[] }[];
  return { id, text: set.find(row => row.id === id)?.turns[0] ?? id, file: path.join(ROOT, `scripts/fixtures/quality-questions/${id}.flac`) };
};

const snapshot = (page: Page): Promise<Snap> =>
  page.evaluate(() => (window as unknown as { __omRealVoicePlayback: RealVoicePlayback }).__omRealVoicePlayback.snapshot());

/**
 * Why the engine left a question, handed out as its place in this list, because a failed run exports no text.
 * 0: the engine answered. 90: it gave no verdict in time and the call goes on without it. 99: no reason was noted.
 */
const LEFT = ['history_unreadable', 'history_undecrypted', 'history_archived', 'history_unmatched', 'history_not_cached', 'history_unanswered',
  'history_unusual', 'history_long', 'history_changed', 'too_late', 'dropped', 'never_admitted', 'private_shape', 'unknown_mate', 'other_chat',
  'not_eligible', 'not_permitted', 'handed_over', 'not_allowed', 'not_begun', 'unsaved'];
function whyLeft(row: TurnRow): number {
  if (row.path !== 'ordinary') return 0;
  const place = LEFT.findIndex(name => row.marks?.[`voice_direct_${name}`] !== undefined);
  return place >= 0 ? place + 1 : row.marks?.voice_engine_silent !== undefined ? 90 : 99;
}

/** One running call, with the turns spoken into it so far. */
class Call {
  readonly owners: { callId: string; chatId: string; userMessageId: string; messageId: string }[] = [];
  readonly pending: { row: TurnRow; chatId: string; ids: string[] }[] = [];
  /**
   * Where the scene is, handed out as a number when it stops, because a failed run exports no text.
   * 1 page open, 2 call running, 90 hanging up; within turn n: n0 speaking, n1 waiting for the question to be heard,
   * n6 heard, waiting for the answer's voice,
   * n2 waiting for its sound, n3 reading the words, n4 waiting for silence, n5 reading the storage.
   */
  step = 0;
  constructor(readonly page: Page, readonly api: string, readonly scene: string, readonly rows: TurnRow[], readonly save: () => void,
    /** Names the scene in the measurements. */
    readonly tag = scene.slice(0, 1)) {}

  /** Speaks a clip into the call. Resolves to the audio clock frame at which it starts. */
  async say(clip: Clip): Promise<number> {
    return this.page.evaluate(async (encoded: string) =>
      (window as unknown as { __omRealVoicePlayback: { playClip(encoded: string): Promise<number> } }).__omRealVoicePlayback.playClip(encoded),
    readFileSync(clip.file).toString('base64'));
  }

  /** Waits for the server to hear the next question: its turn, and the answer's speech with its identity. */
  async heardNext(timeout = 60_000): Promise<{ owner: Call['owners'][number]; snap: Snap }> {
    const asked = this.step;
    let found: { owner: Call['owners'][number]; snap: Snap } | null = null;
    await expect.poll(async () => {
      const snap = await snapshot(this.page);
      const turn = snap.turns.filter(item => !this.owners.some(known => known.userMessageId === item.messageId)).pop();
      if (!turn) return false;
      this.step = asked - asked % 10 + 6;
      // The wire, not the rendered source: all answers of a call are rendered by one player.
      const spoken = snap.proseWire?.find(item => item.chunked && item.identity.callId === turn.callId
        && !this.owners.some(known => known.messageId === item.identity.messageId));
      if (!spoken) return false;
      found = { snap, owner: { callId: turn.callId, chatId: spoken.identity.chatId, messageId: spoken.identity.messageId, userMessageId: turn.messageId } };
      return true;
    }, { timeout, intervals: [250] }).toBe(true);
    const result = found as { owner: Call['owners'][number]; snap: Snap } | null;
    if (!result) throw new Error('No turn was heard');
    this.owners.push(result.owner);
    return result;
  }

  async openConversation(): Promise<void> {
    if (!await this.page.getByTestId('tl-conversation').isVisible().catch(() => false)) await this.page.getByTestId('tl-call-grab').click();
  }

  /** Text of the n-th node of a kind once it stopped growing. */
  async stableText(testId: string, index: number, timeout = 90_000): Promise<string> {
    await this.openConversation();
    const node = this.page.getByTestId(testId).nth(index);
    let previous = '';
    let unchanged = 0;
    await expect.poll(async () => {
      const text = ((await node.innerText({ timeout: 2_000 }).catch(() => '')) ?? '').trim();
      unchanged = text && text === previous ? unchanged + 1 : 0;
      previous = text;
      return unchanged;
    }, { timeout, intervals: [1_000] }).toBeGreaterThanOrEqual(3);
    return previous;
  }

  /** Waits until the answer has been quiet for two seconds, so the next question is not spoken over it. */
  async answerFinished(timeout = 90_000): Promise<void> {
    await expect.poll(async () => {
      const { frame, bursts, sampleRate } = await snapshot(this.page);
      const last = bursts?.[bursts.length - 1];
      return last !== undefined && frame !== undefined && frame - last.last > sampleRate * 2;
    }, { timeout, intervals: [500] }).toBe(true);
  }

  /** Notes which path answered a turn and when its real answer began. Returns the answer without a repeated question. */
  async explain(row: TurnRow, owner: Call['owners'][number], marks: Record<string, number>): Promise<string> {
    const snap = await snapshot(this.page);
    const end = snap.inputEndEpochMs ?? 0;
    const after = (mark: string) => marks[mark] === undefined ? null : Math.round(marks[mark] - end);
    const engine = marks.voice_direct_answer_enqueued !== undefined;
    const handed = Object.values(HANDOVER_STEPS).some(mark => marks[mark] !== undefined);
    // Either sentence comes before the real answer, often with seconds of silence in between.
    const opening = engine ? handed : marks.voice_call_opening_enqueued !== undefined;
    row.path = !engine ? 'ordinary' : handed ? 'handed over' : 'engine';
    row.left = engine ? null : Object.keys(marks).find(mark => STEPPED_ASIDE.test(mark)) ?? null;
    row.marks = Object.fromEntries(Object.entries(marks).map(([mark, at]) => [mark, Math.round(at - end)]));
    row.answerMs = row.firstSoundMs === null ? null
      : await mainAnswerMs(this.page, snap, owner, row.firstSoundMs, after('voice_tts_second_text'), opening);
    return realAnswer(row.answer, opening);
  }

  async stored(owner: Call['owners'][number], timeout = 25_000): Promise<number> {
    let state = 1;
    await expect.poll(async () => (state = await storedState(this.page, this.api, owner.chatId, [owner.userMessageId, owner.messageId])),
      { timeout }).toBe(0).catch(() => {});
    return state;
  }
}

/** An answer without its button, and without the sentence before it that only repeats the question or hands it over. */
function realAnswer(text: string, opening: boolean): string {
  const lines = text.split('\n').map(line => line.trim()).filter(line => line && !/^Say it again$/i.test(line));
  return lines.slice(opening ? 1 : 0).join('\n');
}

/** First sound after `after` (an audio frame) in ms after `from`, or null. */
function soundAfter(snap: Snap, from: number, after = from): number | null {
  const burst = snap.bursts?.find(item => item.last > after);
  return burst ? Math.round((Math.max(burst.first, after) - from) * 1000 / snap.sampleRate) : null;
}

/** A follow-up (or first) question spoken to the call and everything checked about its turn. Returns what went wrong. */
async function askTurn(call: Call, n: number, clip: Clip, want: { heard: RegExp; answer: RegExp[] },
  env: Pick<ConversationEnv, 'record' | 'marks'>): Promise<string[]> {
  const { record } = env;
  const problems: string[] = [];
  const row: TurnRow = { scene: call.scene, turn: n, question: clip.text, heard: '', answer: '', firstSoundMs: null, substantiveMs: null, stored: -1, charges: -1, ok: 0 };
  call.rows.push(row);
  call.step = n * 10;
  await call.say(clip);
  call.step = n * 10 + 1;
  const { owner, snap } = await call.heardNext();
  call.step = n * 10 + 2;
  const inputEnd = snap.input?.last ?? 0;
  let fresh = snap;
  await expect.poll(async () => soundAfter(fresh = await snapshot(call.page), inputEnd) !== null, { timeout: 30_000, intervals: [250] }).toBe(true).catch(() => {});
  row.firstSoundMs = soundAfter(fresh, inputEnd);
  row.substantiveMs = qualifiedVoiceTiming(fresh, owner)?.substantiveMs ?? null;
  record(`voice_c${call.tag}t${n}_sound`, row.firstSoundMs);
  call.save();
  if (row.firstSoundMs === null) problems.push(`${call.scene} turn ${n}: no answer sound was heard`);
  call.step = n * 10 + 3;
  row.heard = await call.stableText('tl-conversation-user', n - 1, 30_000).catch(() => '');
  // One word of a longer question means that it was cut in two.
  record(`voice_c${call.tag}t${n}_words`, row.heard.split(/\s+/).filter(Boolean).length);
  let real = '';
  await expect.poll(async () => {
    row.answer = await call.stableText('tl-conversation-answer', n - 1);
    real = await call.explain(row, owner, await env.marks(call.page, owner.userMessageId) ?? {});
    return real.length;
  }, { timeout: 90_000, intervals: [2_000] }).toBeGreaterThan(0).catch(() => {});
  record(`voice_c${call.tag}t${n}_answer`, row.answerMs ?? null);
  record(`voice_c${call.tag}t${n}_why`, whyLeft(row));
  call.step = n * 10 + 4;
  await call.answerFinished();
  call.step = n * 10 + 5;
  if (want.heard.test(row.heard)) row.ok |= 1; else problems.push(`${call.scene} turn ${n}: the words heard do not fit the question`);
  if (want.answer.every(words => words.test(real))) row.ok |= 2; else problems.push(`${call.scene} turn ${n}: the answer is not on topic`);
  row.stored = await call.stored(owner);
  if (row.stored === 0) row.ok |= 4; else problems.push(`${call.scene} turn ${n}: not stored encrypted once (state ${row.stored})`);
  call.pending.push({ row, chatId: owner.chatId, ids: [owner.userMessageId, owner.messageId] });
  call.save();
  return problems;
}

/** Hangs up and reads what each turn was charged, and that the chat holds exactly these messages, encrypted. */
async function settle(call: Call, account: Page, problems: string[], mark: (step: string, value: number) => void): Promise<void> {
  call.step = 90;
  await hangUp(call.page, 4_000).catch(() => {});
  for (const { row, chatId, ids } of call.pending) {
    let charges = -1;
    await expect.poll(async () => (charges = await answerCharges(account, call.api, chatId, ids)), { timeout: 24_000, intervals: [1_000, 6_000] }).toBe(1).catch(() => {});
    row.charges = charges;
    if (charges === 1) row.ok |= 8; else problems.push(`${row.scene} turn ${row.turn}: charged ${charges} times, not once`);
    mark(`t${row.turn}ok`, row.ok);
    if (row.stored > 0) mark(`t${row.turn}stored`, row.stored);
    if (charges !== 1) mark(`t${row.turn}charges`, Math.max(0, charges));
  }
  const chats = new Map<string, string[]>();
  for (const { chatId, ids } of call.pending) chats.set(chatId, [...(chats.get(chatId) ?? []), ...ids]);
  for (const [chatId, ids] of chats) {
    const state = await account.evaluate(async ({ api, chatId, ids }) => {
      const query = new URLSearchParams({ direction: 'latest', limit: '50', respect_compression_boundary: 'false' });
      const response = await fetch(api + '/v1/chats/' + encodeURIComponent(chatId) + '/messages/window?' + query, { credentials: 'include', cache: 'no-store' });
      if (!response.ok) return 'unreadable';
      const rows = ((await response.json()).messages as Record<string, unknown>[]).filter(row => row.role === 'user' || row.role === 'assistant');
      if (rows.length !== ids.length || ids.some(id => rows.filter(row => row.message_id === id).length !== 1)) return `${rows.length} messages for ${ids.length} expected`;
      return rows.every(row => typeof row.encrypted_content === 'string' && typeof row.content !== 'string') ? 'ok' : 'not encrypted';
    }, { api: call.api, chatId, ids });
    const count = /^\d+/.exec(state)?.[0];
    if (state !== 'ok') mark('messages', count ? Number(count) : state === 'unreadable' ? 1001 : 1002);
    if (state !== 'ok') problems.push(`${call.scene}: the chat holds the wrong messages (${state})`);
  }
  call.save();
}

const LISBON = /lisbon|lissabon|lisboa/i;
/** About 550,000 in the city, or the two to three million of the whole region. */
const PEOPLE = /\b5\d\d[.,\s\u202f]?\d{3}|\b5\d\d[ -]?(thousand|tausend)|half a million|halbe Million|\b[23]([.,]\d+)?[ -]?(million|mio)/i;
const BIGGER = /larger|bigger|more|yes|times|größer|groesser|mehr|ja\b|mal\b|einwohner|population/i;

/** Name of a scene in the record. */
const LABELS: Record<string, string> = { english: 'english follow-ups', german: 'german follow-ups', over: 'talking over the answer', mute: 'mute',
  cut: 'connection cut', slow: 'slow connection' };
type Group = readonly [tag: string, viewport: { width: number; height: number }, mobile: boolean, scenes: readonly string[]];
const SCENES: readonly Group[] = [
  ['l', { width: 1280, height: 800 }, false, ['english', 'german']],
  ['p', { width: 390, height: 844 }, true, ['over', 'mute', 'cut', 'slow']],
];
/** "How many people live in Lisbon?" as the first question of a call, and the same after Lisbon as the third one. */
export const PAIRS: readonly Group[] = [
  ['l', { width: 1280, height: 800 }, false, ['ef1', 'et1', 'gf1', 'gt1']],
  ['p', { width: 390, height: 844 }, true, ['ef2', 'et2', 'gf2', 'gt2']],
];
const pairLabel = (name: string) => `${name[0] === 'e' ? 'english' : 'german'} pair ${name[2]}, ${name[1] === 'f' ? 'first' : 'third'} question`;

/** Runs every scene; throws at the end with all failed scenes. */
export async function runConversations(env: ConversationEnv, groups: readonly Group[] = SCENES): Promise<void> {
  const { testInfo } = env;
  const rows: TurnRow[] = [];
  const failures: string[] = [];
  const videos: string[] = [];
  const file = testInfo.outputPath('voice-conversations.json');
  const save = () => writeFileSync(file, JSON.stringify({ schemaVersion: 1, turns: rows.map(row => ({
    ...row, answer: row.answer.slice(0, 6_000), path: row.path ?? '', left: row.left ?? '', answerMs: row.answerMs ?? null, marks: row.marks ?? {} })), failures: failures.map(text => text.slice(0, 600)) }));
  let sample: ReturnType<typeof qualifiedVoiceTiming> = null;
  save();
  try {
    for (const [tag, viewport, mobile, scenes] of groups) {
      const context: BrowserContext = await createIsolatedBrowserContext(env.browser, env.state, {
        viewport, isMobile: mobile, hasTouch: mobile, permissions: ['microphone'],
        recordVideo: { dir: testInfo.outputPath(`calls-${tag}`), size: viewport },
      });
      const account: Page = await context.newPage();
      try {
        await loginToTestAccount(account);
        await env.saveModel(account);
        await acceptVoiceNotice(account, env.api);
      } catch (error) {
        failures.push(`${tag === 'l' ? 'laptop' : 'phone'}: the account could not be prepared: ${String(error).slice(0, 200)}`);
        save();
        await context.close();
        continue;
      }
      for (const name of scenes) {
        const label = LABELS[name] ?? pairLabel(name);
        const first = ({ english: turnClip('en_capital'), german: turnClip('de_capital'), over: qualityClip('en_longer_job'), mute: qualityClip('en_fact'),
          cut: turnClip('en_capital'), slow: qualityClip('en_fact') } as Record<string, Clip>)[name] ?? pairClips(name)[0];
        const page = await context.newPage();
        const recording = await installProofAudio(page, testInfo.outputPath(`sound-${name}`));
        const call = new Call(page, env.api, label, rows, save, LABELS[name] ? undefined : name);
        const problems: string[] = [];
        const mark = (step: string, value: number) => env.record(`voice_${name}_${step}`, value);
        try {
          await installRealVoicePlayback(page, readFileSync(first.file), undefined, { roomNoise: true });
          await openStartPage(page, env.app);
          let cdp: Awaited<ReturnType<BrowserContext['newCDPSession']>> | null = null;
          if (name === 'slow') {
            // 400 ms latency and 400 kbit/s both ways, from before the call starts until the scene ends.
            cdp = await context.newCDPSession(page);
            await cdp.send('Network.enable');
            await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 });
          }
          call.step = 1;
          await startSpokenCall(page);
          call.step = 2;
          try {
            await scene(name, call, env, problems);
          } finally {
            await cdp?.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
            await context.setOffline(false);
          }
          await settle(call, account, problems, mark);
          // One turn in the call: its measurement is the sample of the receipt.
          if (!sample && call.owners.length === 1) sample = qualifiedVoiceTiming(await snapshot(page), call.owners[0]);
        } catch (error) {
          problems.push(`${label}: ${String(error).split('\n')[0].slice(0, 300)}`);
          mark('stopped_at', call.step);
          await recordScreens(page, testInfo, name);
        }
        mark('problems', problems.length);
        failures.push(...problems);
        save();
        await hangUp(page, 1_000).catch(() => {});
        videos.push(...await recording.finish().catch(() => []));
      }
      await context.close();
    }
  } finally {
    save();
    await testInfo.attach('voice-conversations', { path: file, contentType: 'application/json' });
  }
  if (failures.length) throw new Error(`${failures.length} problems in the conversations: ${failures.join(' | ')}`);
  if (!sample || !videos.length) throw new Error('No spoken answer was measured or recorded');
  writeFileSync(testInfo.outputPath('real-web-voice-timing.json'), JSON.stringify({ sourceCommit: env.commit, lastVoicedToCueMs: sample.cueMs,
    lastVoicedToSubstantiveMs: sample.substantiveMs, sampleRate: sample.sampleRate, sameEncryptedChat: true }));
  joinVideos(videos, testInfo.outputPath('signed-in-voice-with-audio.webm'));
}

/** The questions of one call of a pair. The measured one is the last. */
function pairClips(name: string): Clip[] {
  const language = name[0] === 'e' ? 'en' : 'de';
  return name[1] === 'f' ? [turnClip(`${language}_lisbon_people`)]
    : [qualityClip(`${language}_fact`), turnClip(`${language}_capital`), turnClip(`${language}_people`)];
}

async function recordScreens(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(`failed-${name}`, { body: await page.screenshot().catch(() => Buffer.alloc(0)), contentType: 'image/png' });
}

function joinVideos(videos: string[], proof: string): void {
  const size = 'scale=1280:844:force_original_aspect_ratio=decrease,pad=1280:844:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=15';
  const joined = spawnSync('ffmpeg', ['-v', 'error', '-y', ...videos.flatMap(file => ['-i', file]), '-filter_complex',
    videos.map((_, i) => `[${i}:v]${size}[v${i}];[${i}:a]aresample=48000,aformat=channel_layouts=mono[a${i}];`).join('')
      + videos.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${videos.length}:v=1:a=1[v][a]`,
    '-map', '[v]', '-map', '[a]', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '900k', '-c:a', 'libopus', proof],
  { timeout: 10 * 60_000 });
  if (joined.status !== 0) renameSync(videos[0], proof);
}

/** The asserted content of one scene. Anything wrong is collected in `problems`; a call that stops answering throws. */
async function scene(name: string, call: Call, env: ConversationEnv, problems: string[]): Promise<void> {
  const { page } = call;
  const { record } = env;
  if (name === 'english' || name === 'german') {
    const en = name === 'english';
    const c = (id: string) => turnClip(`${en ? 'en' : 'de'}_${id}`);
    problems.push(...await askTurn(call, 1, c('capital'), { heard: /portugal/i, answer: [LISBON] }, env));
    problems.push(...await askTurn(call, 2, c('people'), { heard: en ? /people|live/i : /menschen|leben|wohnen/i, answer: [PEOPLE] }, env));
    problems.push(...await askTurn(call, 3, c('porto'), { heard: /porto/i, answer: [/lisbon|lissabon|porto/i, BIGGER] }, env));
  } else if (!LABELS[name]) {
    const clips = pairClips(name);
    const en = name[0] === 'e';
    const people = { heard: en ? /people|live/i : /menschen|leben|wohnen/i, answer: [PEOPLE] };
    const before = [{ heard: en ? /einstein/i : /zugspitze/i, answer: [en ? /1955/ : /29\d\d|2[.,\s\u202f]?9\d\d/] }, { heard: /portugal/i, answer: [LISBON] }];
    for (const [index, clip] of clips.entries()) {
      problems.push(...await askTurn(call, index + 1, clip, index === clips.length - 1 ? people : before[index], env));
    }
  } else if (name === 'over') {
    // A long answer is playing; a second question starts while it is audibly playing.
    const longJob = qualityClip('en_longer_job');
    const second = qualityClip('en_fact');
    const one: TurnRow = { scene: call.scene, turn: 1, question: longJob.text, heard: '', answer: '', firstSoundMs: null, substantiveMs: null, stored: -1, charges: -1, ok: 0 };
    call.rows.push(one);
    call.step = 10;
    await call.say(longJob);
    call.step = 11;
    const { owner: first, snap } = await call.heardNext();
    const inputEnd = snap.input?.last ?? 0;
    await expect.poll(async () => {
      const now = await snapshot(page);
      // The answer has been heard for two and a half seconds and is sounding right now.
      const heard = (now.bursts ?? []).filter(burst => burst.last > inputEnd);
      const last = heard[heard.length - 1];
      const length = heard.reduce((sum, burst) => sum + burst.last - Math.max(burst.first, inputEnd), 0);
      return last !== undefined && now.frame !== undefined && length > now.sampleRate * 2.5 && now.frame - last.last < now.sampleRate * 0.3;
    }, { timeout: 60_000, intervals: [200] }).toBe(true);
    const playing = await snapshot(page);
    one.firstSoundMs = soundAfter(playing, inputEnd);
    const last = playing.bursts?.[playing.bursts.length - 1];
    if (!last || playing.frame === undefined || playing.frame - last.last > playing.sampleRate * 0.5) problems.push(`${call.scene}: the first answer was not playing when the second question started`);
    call.step = 20;
    const startedAt = await call.say(second);
    call.step = 21;
    const { owner } = await call.heardNext();
    call.step = 23;
    let after = await snapshot(page);
    const secondEnd = after.input?.last ?? startedAt;
    await expect.poll(async () => soundAfter(after = await snapshot(page), secondEnd) !== null, { timeout: 30_000, intervals: [250] }).toBe(true).catch(() => {});
    // The old voice ends in the last stretch of sound that began before the second question was finished.
    const old = (after.bursts ?? []).filter(burst => burst.first < secondEnd).pop();
    const stopMs = old ? Math.round((old.last - startedAt) * 1000 / after.sampleRate) : null;
    record('voice_c3_stop', stopMs === null ? null : Math.max(0, stopMs));
    if (stopMs === null || old!.last > secondEnd) problems.push(`${call.scene}: the first voice was still speaking when the second question ended (${stopMs} ms after it began)`);
    const row: TurnRow = { scene: call.scene, turn: 2, question: second.text, heard: '', answer: '', firstSoundMs: soundAfter(after, secondEnd), substantiveMs: null, stored: -1, charges: -1, ok: 0 };
    call.rows.push(row);
    record('voice_c3t2_sound', row.firstSoundMs);
    if (row.firstSoundMs === null) problems.push(`${call.scene}: the second question got no answer sound`);
    one.heard = await call.stableText('tl-conversation-user', 0, 30_000).catch(() => '');
    one.answer = await call.stableText('tl-conversation-answer', 0).catch(() => '');
    one.ok = /pack|hik|wander/i.test(one.heard) && one.answer.length > 0 ? 3 : 0;
    row.heard = await call.stableText('tl-conversation-user', 1, 30_000).catch(() => '');
    row.answer = await call.stableText('tl-conversation-answer', 1);
    const real = await call.explain(row, owner, await env.marks(page, owner.userMessageId) ?? {});
    record('voice_c3t2_why', whyLeft(row));
    await call.explain(one, first, await env.marks(page, first.userMessageId) ?? {});
    // Its times would count from the second question.
    one.answerMs = null;
    delete one.marks;
    await call.answerFinished();
    if (/einstein/i.test(row.heard)) row.ok |= 1; else problems.push(`${call.scene}: the second question was not heard`);
    if (/1955/.test(real)) row.ok |= 2; else problems.push(`${call.scene}: the second answer is not about Einstein's death`);
    row.stored = await call.stored(owner);
    if (row.stored === 0) row.ok |= 4; else problems.push(`${call.scene}: the second turn is not stored encrypted once (state ${row.stored})`);
    call.pending.push({ row, chatId: owner.chatId, ids: [owner.userMessageId, owner.messageId] });
    // The interrupted first answer is stored too: the chat must hold these four messages, no more.
    call.pending.push({ row: one, chatId: first.chatId, ids: [first.userMessageId, first.messageId] });
    call.save();
  } else if (name === 'mute') {
    const mute = page.getByTestId('tl-call-mute');
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await call.say(qualityClip('en_fact'));
    // playwright-determinism: allow (a muted question must stay unheard; only passing time shows it)
    await page.waitForTimeout(9_000);
    const muted = await snapshot(page);
    if (muted.turns.length || (muted.bursts?.length ?? 0) || muted.proseSources.length) problems.push(`${call.scene}: something was transcribed or answered while muted`);
    if (await page.getByTestId('tl-call-said').count()) problems.push(`${call.scene}: words were shown while muted`);
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    problems.push(...await askTurn(call, 1, qualityClip('en_explain'), { heard: /sky/i, answer: [/scatter|blue|wavelength|light/i] }, env));
  } else if (name === 'cut') {
    problems.push(...await askTurn(call, 1, turnClip('en_capital'), { heard: /portugal/i, answer: [LISBON] }, env));
    const bar = page.getByTestId('tl-call-bar');
    call.step = 17;
    await call.page.context().setOffline(true);
    // The browser's offline switch leaves an open socket alone, so the connection is broken by hand.
    const broken = await page.evaluate(() => (window as unknown as { __omRealVoicePlayback: { breakCall(): boolean } }).__omRealVoicePlayback.breakCall());
    record('voice_c4_cut_seen', broken ? 1 : 0);
    if (!broken) problems.push(`${call.scene}: there was no open connection to break`);
    // playwright-determinism: allow (the length of the cut is what this scene is about)
    await page.waitForTimeout(4_000);
    const connections = (await snapshot(page)).stt.length;
    await call.page.context().setOffline(false);
    call.step = 18;
    // The server answers the new connection with `ready`, in the same chat and without a tap.
    await expect.poll(async () => (await snapshot(page)).stt.length, { timeout: 45_000, intervals: [500] }).toBeGreaterThan(connections);
    await expect(bar).toHaveAttribute('data-status', 'live');
    problems.push(...await askTurn(call, 2, turnClip('en_people'), { heard: /people|live/i, answer: [PEOPLE] }, env));
  } else {
    problems.push(...await askTurn(call, 1, qualityClip('en_fact'), { heard: /einstein/i, answer: [/1955/] }, env));
  }
}
