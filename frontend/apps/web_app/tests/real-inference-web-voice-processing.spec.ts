/* eslint-disable @typescript-eslint/no-require-imports -- Repository Playwright helpers use CommonJS. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import {
  installRealVoicePlayback, qualifiedVoiceTiming, VOICE_PCM_PHASES, voicePcmProgress, type RealVoicePlayback,
} from './helpers/real-voice-playback';
import { firstSentence, limitedMarks, loadQualityQuestions, readFinishedAnswer, saveAnswers, type SavedAnswer } from './helpers/quality-questions';
import { openConversation, readAnswer, sendAsNewCard, writeQuestion } from './helpers/prod-smoke-timeline';
import { installProofAudio, proofAudioLaunchArgs } from './helpers/proof-audio';
import {
  acceptVoiceNotice, answerCharges, conversationShows, ENGINE_STEPS, HANDOVER_STEPS, hangUp, mainAnswerMs, openStartPage, ORDINARY_STEPS,
  SPOKEN_QUESTIONS, startSpokenCall, STEPPED_ASIDE, storedState,
} from './helpers/spoken-questions';
import { PAIRS, runConversations } from './helpers/voice-conversations';
import { runSafariCalls } from './helpers/safari-calls';
import { wantPictures } from './helpers/written-pictures';

const { test, expect } = require('./helpers/cookie-audit');
const {
  createIsolatedBrowserContext, declareTestState, loginToTestAccount, sendMessage,
  waitForAssistantMessage, waitForChatReady,
} = require('./helpers/chat-test-helpers');
const { getTestAccount } = require('./signup-flow-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');
const { createVideoProofRuntime, defineVideoProof } = require('./helpers/video-proof');

const ROOT = path.resolve(__dirname, '../../../..');
const FIXTURE_HASH = '450d3653febb63b6e3cc6516afc7d000eb631e1426dc3fd821c16265f25dbe90';
const PROFILE = 'codex-real-web-voice';
// The `simple` test-model tier (backend/shared/testing/real_inference_models.json).
const TEST_MODEL = realInferenceModel('simple');
const MODEL_ID = TEST_MODEL.cliId;
const MODEL_NAME = TEST_MODEL.displayName;
const FOLLOW_UP = 'And Spain?';
const PAID_CALL_LIMIT_MS = 45_000;
const CASES = new Map([
  ['worker benchmark baseline', 'baseline'],
  ['worker benchmark lite', 'lite'],
  ['worker benchmark standard', 'standard'],
]);
const CASE_TITLE = process.env.CI_CASE_TITLE ?? '';
const PRODUCTION_PATH_CASE = 'voice turn on the production path without the warm chat transport';
const SPOKEN_QUESTIONS_CASE = 'ten spoken questions on the ordinary path';
const VOICE_ENGINE_CASE = 'ten spoken questions with the voice engine';
// The quality set (scripts/fixtures/quality-questions), spoken on either voice path or typed.
const QUALITY_ORDINARY_CASE = 'quality questions on the ordinary path';
const QUALITY_ENGINE_CASE = 'quality questions with the voice engine';
const QUALITY_TYPED_CASE = 'quality questions typed';
const QUALITY_VOICE_CASES = new Set([QUALITY_ORDINARY_CASE, QUALITY_ENGINE_CASE]);
// Whole conversations in one call (helpers/voice-conversations.ts).
const CONVERSATIONS_CASE = 'conversations with the voice engine';
// The same question as the first and as the third one of a call.
const PAIRS_CASE = 'question pairs with the voice engine';
// Calls in a row on a phone in Safari's engine, with an echo (helpers/safari-calls.ts).
const SAFARI_CASE = 'ten calls in the engine of Safari';
const ENGINE_CASES = new Set([VOICE_ENGINE_CASE, QUALITY_ENGINE_CASE, CONVERSATIONS_CASE, PAIRS_CASE, SAFARI_CASE]);
const TEXT_ONLY = CASE_TITLE.startsWith('worker benchmark text ');
const BENCHMARK = CASES.get(CASE_TITLE.replace('worker benchmark text ', 'worker benchmark '));
const concurrentAccountState = declareTestState({
  auth: 'Second isolated CI account signs in with password and TOTP',
  browserStorage: 'fresh',
  account: 'Fresh account reserved for the concurrent text turn',
  chat: 'Starts a new chat for the measured text turn',
  notifications: 'Fresh account defaults',
  securityReminders: 'Handled by the shared sign-in helper',
});

const VOICE_PHASES = [
  'started', 'runtime_verified', 'fixture_verified', 'frontend_version_verified',
  'sign_in_started', 'signed_in', 'second_tab_open', 'capture_ready',
  'microphone_adapter_ready', 'chat_ready', 'model_saved', 'call_start_clicked',
  'privacy_prompt_seen', 'privacy_prompt_accepted', 'listening', 'mic_injection_started',
  'mic_injection_complete', 'audio_stream_end_sent', 'final_transcript_visible',
  // Diagnostic milestones: they name what the backend did after the transcript
  // (no content), so a failed scoped run says where the turn stopped.
  'model_first_token', 'model_error_reply', 'model_reply_final', 'first_speech_audio_frame',
  'voice_call_error', 'voice_call_server_ended', 'reply_absent', 'reply_without_expected_text',
  'reply_visible', 'reply_identity_verified',
  ...VOICE_PCM_PHASES,
  'pcm_verified', 'call_ended', 'typed_sent',
  'typed_model_first_token', 'typed_model_error_reply', 'typed_model_reply_final',
  'typed_reply_absent', 'typed_reply_without_expected_text', 'typed_reply_received',
  'typed_user_message_verified', 'typed_model_name_verified', 'typed_same_chat_link_verified',
  'typed_reply_visible', 'encrypted_rows_http_error', 'encrypted_rows_row_count_mismatch',
  'encrypted_rows_identity_mismatch', 'encrypted_rows_not_encrypted', 'reloaded_chat_ready',
  'reloaded_identities_verified', 'reloaded_spoken_turn_verified',
  'reloaded_voice_question_missing', 'reloaded_voice_question_duplicated', 'reloaded_voice_answer_missing', 'reloaded_voice_answer_duplicated', 'reloaded_typed_question_missing', 'reloaded_typed_question_duplicated', 'reloaded_typed_answer_missing', 'reloaded_typed_answer_duplicated',
  'encrypted_rows_verified', 'reloaded_chat_verified', 'timing_written', 'mux_started',
  'mux_finished', 'passed',
] as const;

// Measured input-to-output durations of the spoken turn, from the proof audio.
const VOICE_MEASURES = ['last_voiced_to_cue_ms', 'last_voiced_to_answer_audio_ms'] as const;
// Server stage marks the CI receipt admits (scripts/ci_environment.py keeps the same rule).
const SERVER_PHASE = /^((voice|api|worker|model|stream|warm|speculative)_[a-z0-9_]{1,52}|preprocessing_start|preprocess_prefetch_started)$/;

function recordVoiceProgress(file: string) {
  const started = performance.now();
  // Wall-clock start, so the server's epoch-ms turn timeline joins these phases
  // (browser and backend share the runner clock). Only offsets are written.
  const epochStartMs = Date.now();
  const phases: Partial<Record<(typeof VOICE_PHASES)[number], number>> = { started: 0 };
  const serverPhases: Record<string, number> = {};
  const measures: Partial<Record<(typeof VOICE_MEASURES)[number], number>> = {};
  const persist = () => {
    try {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = file + '.tmp';
      writeFileSync(temporary, JSON.stringify({ schemaVersion: 1, phases, ...(Object.keys(serverPhases).length ? { serverPhases } : {}), ...(Object.keys(measures).length ? { measures } : {}) }) + '\n', { mode: 0o600 });
      renameSync(temporary, file);
    } catch {
      // Keep the last complete receipt. Evidence never changes a proof assertion.
    }
  };
  persist();
  const phase = (name: (typeof VOICE_PHASES)[number]) => {
    if (!VOICE_PHASES.includes(name) || Object.hasOwn(phases, name)) return;
    phases[name] = Math.max(0, Math.min(180_000, Math.round(performance.now() - started)));
    persist();
  };
  return Object.assign(phase, {
    /** One measured value of a spoken question, in ms after its last voiced sample. */
    question(name: string, ms: number | null) {
      if (ms === null || !SERVER_PHASE.test(name) || !Number.isFinite(ms) || ms < 0 || ms > 180_000) return;
      serverPhases[name] = Math.round(ms);
      persist();
    },
    /** Server stage marks (epoch ms) of one turn, as offsets from the test start. */
    server(marks: Record<string, unknown> | null) {
      for (const [name, epoch] of Object.entries(marks ?? {})) {
        const offset = typeof epoch === 'number' ? Math.round(epoch - epochStartMs) : -1;
        if (SERVER_PHASE.test(name) && offset >= 0 && offset <= 180_000) serverPhases[name] = offset;
      }
      persist();
    },
    measure(name: (typeof VOICE_MEASURES)[number], ms: number | null) {
      if (!VOICE_MEASURES.includes(name) || ms === null || !Number.isFinite(ms) || ms < 0 || ms > 180_000) return;
      measures[name] = Math.round(ms);
      persist();
    },
  });
}

const voiceProof = defineVideoProof({
  id: 'real-signed-in-web-voice',
  title: 'A spoken question and typed follow-up stay in the same chat',
  surface: 'web',
  domain: 'localhost',
  devices: ['web-laptop'],
  transcript: [
    { id: 'audible-answer', text: 'Ask about France and hear the assistant answer.', checkpoint: 'audible-answer', devices: ['web-laptop'] },
    { id: 'saved-turns', text: 'Type a follow-up about Spain. Both turns reappear in the same chat after reload.', checkpoint: 'saved-turns', devices: ['web-laptop'] },
  ],
  assertions: [
    { id: 'assistant-audio', checkpoint: 'audible-answer', visual: 'The spoken question and the model answer about Paris appear with audible speech.', devices: ['web-laptop'] },
    { id: 'same-chat', checkpoint: 'saved-turns', visual: 'The conversation shows the original France voice turn and the typed Spain follow-up after reload.', devices: ['web-laptop'] },
  ],
  tutorial: { readingWordsPerSecond: 2.5, minimumHoldMs: 1800, maximumHoldMs: 5000 },
});

function exactVoiceProofRuntime() {
  const app = new URL(process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:5173');
  const api = new URL(process.env.PLAYWRIGHT_TEST_API_URL || 'http://localhost:8000');
  const commit = process.env.BUILD_COMMIT_SHA;
  requireRealInference('Signed-in web voice proof', app.origin);
  if (process.env.CI !== 'true' || process.env.OPENMATES_CI_ISOLATED !== '1'
    || process.env.OPENMATES_CI_REAL_WEB_VOICE !== '1'
    || !commit || !/^[a-f0-9]{40}$/.test(commit)
    || [app.hostname, api.hostname].some(host => host !== 'localhost' && host !== '127.0.0.1')
    || app.port !== '5173' || api.port !== '8000' || app.protocol !== 'http:' || api.protocol !== 'http:') {
    throw new Error('The exact isolated web voice proof lane is required');
  }
  const receipt = JSON.parse(readFileSync(path.join(ROOT, 'test-results/ci-environment.json'), 'utf8'));
  if (receipt.environment !== 'github-isolated' || receipt.source_commit !== commit
    || receipt.frontend?.source_commit !== commit || receipt.real_inference_profile !== PROFILE
    || receipt.shared_dev_https !== 'rejected' || receipt.provider_egress !== 'real-inference-allowlist'
    || !receipt.services?.api?.running || !receipt.services?.['ai-worker']?.running
    || receipt.worker_benchmark_profile !== BENCHMARK
    || ((BENCHMARK === undefined || BENCHMARK === 'baseline') && !receipt.services?.['speech-worker']?.running)
    || JSON.stringify(receipt.real_inference_providers) !== JSON.stringify(['anthropic', 'assemblyai', 'elevenlabs', 'mistral_ai', 'openai', 'typesafe'])) {
    throw new Error('The runner did not attest the exact web voice source and providers');
  }
  // The isolated egress list above permits the call's transcription, chat,
  // decision and synthesis providers. Successful reply playback therefore
  // also covers speech when the former speech classifier is unreachable.
  return { app: app.origin, api: api.origin, commit };
}

type VoicePhase = (typeof VOICE_PHASES)[number];

/** Records, by name only, when the turn reached each backend milestone. */
function observeVoiceDiagnostics(page: Page, phase: (name: VoicePhase) => void, typedSent: () => boolean) {
  page.on('websocket', socket => {
    const voice = new URL(socket.url()).pathname.endsWith('/voice-call');
    if (voice) socket.on('framesent', ({ payload }) => {
      if (typeof payload === 'string' && payload.includes('"audio_stream_end"')) phase('audio_stream_end_sent');
    });
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let event;
      try { event = JSON.parse(payload); } catch { return; }
      const type = event?.type;
      if (type === 'assistant_speech_audio') phase('first_speech_audio_frame');
      if (voice && type === 'error') phase('voice_call_error');
      if (voice && type === 'ended') phase('voice_call_server_ended');
      if (type !== 'ai_message_update' || !event.payload) return;
      const { is_final_chunk: final, full_content_so_far: content } = event.payload;
      // After the typed follow-up is sent, the same signals belong to its reply.
      const typed = typedSent();
      if (content === 'chat.an_error_occured') phase(typed ? 'typed_model_error_reply' : 'model_error_reply');
      else if (typeof content === 'string' && content.trim()) phase(typed ? 'typed_model_first_token' : 'model_first_token');
      if (final) phase(typed ? 'typed_model_reply_final' : 'model_reply_final');
    });
  });
}

function probeSnapshot(page: Page) {
  return page.evaluate(() => (window as unknown as { __omRealVoicePlayback: RealVoicePlayback }).__omRealVoicePlayback.snapshot());
}

function observeTextStream(page: Page) {
  const submitted = new Map<string, number>();
  const firstToken = new Map<string, number>();
  const finished = new Set<string>();
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/v1/ws') return;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let event;
      try { event = JSON.parse(payload); } catch { return; }
      if (event?.type !== 'chat_turn_admit') return;
      const id = event.payload?.message_id;
      if (typeof id === 'string' && !submitted.has(id)) submitted.set(id, performance.now());
    });
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let event;
      try { event = JSON.parse(payload); } catch { return; }
      if (event?.type !== 'ai_message_update' || !event.payload) return;
      const { user_message_id: id, is_final_chunk: final, full_content_so_far: content } = event.payload;
      const start = submitted.get(id);
      if (start === undefined || typeof content !== 'string' || !content.trim()
        || content === 'chat.an_error_occured') return;
      if (!final && !firstToken.has(id)) firstToken.set(id, performance.now() - start);
      if (final) finished.add(id);
    });
  });
  return async (id: string, timeout: number) => {
    await expect.poll(() => finished.has(id) && firstToken.has(id), { timeout }).toBe(true);
    const elapsed = firstToken.get(id);
    if (elapsed === undefined) throw new Error('No matching streamed text token');
    return Math.round(elapsed);
  };
}

async function saveModel(page: Page, api: string) {
  const saved = await page.evaluate(async ({ api, model }) => {
    const response = await fetch(api + '/v1/settings/ai-model-defaults', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        default_ai_model_simple: model,
        default_ai_model_complex: model,
        default_ai_model_most_demanding: model,
      }),
    });
    return response.ok;
  }, { api, model: MODEL_ID });
  expect(saved).toBe(true);
}

async function readServerMarks(page: Page, api: string, id: string) {
  return page.evaluate(async ({ api, id }) => {
    const response = await fetch(api + '/v1/debug/turn-timeline/' + encodeURIComponent(id), {
      credentials: 'include', cache: 'no-store',
    });
    return response.ok ? (await response.json()).marks as Record<string, number> : null;
  }, { api, id });
}

type EncryptedRowsState = 'ok' | 'http_error' | 'row_count_mismatch' | 'identity_mismatch' | 'not_encrypted';

async function verifyEncryptedRows(page: Page, api: string, chatId: string, turns: string[]): Promise<EncryptedRowsState> {
  return page.evaluate(async ({ api, chatId, turns }): Promise<EncryptedRowsState> => {
    const query = new URLSearchParams({ direction: 'latest', limit: '20', respect_compression_boundary: 'false' });
    const response = await fetch(api + '/v1/chats/' + encodeURIComponent(chatId) + '/messages/window?' + query,
      { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return 'http_error';
    const { messages } = await response.json();
    if (!Array.isArray(messages)) return 'http_error';
    const roles = ['user', 'assistant', 'user', 'assistant'];
    const rows = messages.filter(row => row.role === 'user' || row.role === 'assistant');
    if (rows.length !== turns.length) return 'row_count_mismatch';
    const matched = turns.map(id => rows.find(item => item.message_id === id));
    if (matched.some((row, index) => row?.role !== roles[index])) return 'identity_mismatch';
    return matched.every(row => typeof row.encrypted_content === 'string'
      && row.encrypted_content.length > 24 && typeof row.content !== 'string') ? 'ok' : 'not_encrypted';
  }, { api, chatId, turns });
}

test.describe.configure({ retries: 0 });
test.use({
  permissions: ['microphone'],
  launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }), ignoreDefaultArgs: ['--mute-audio'] },
});

async function exerciseVoice({ page: loginPage }: { page: Page }, testInfo: TestInfo) {
    test.setTimeout(BENCHMARK ? 230_000 : 150_000);
    const phase = recordVoiceProgress(testInfo.outputPath('real-web-voice-progress.json'));
    const { app, api, commit } = exactVoiceProofRuntime();
    phase('runtime_verified');
    if (!getTestAccount().email) throw new Error('The isolated browser test account is required');
    const fixture = readFileSync(path.join(ROOT, 'scripts/fixtures/voice-call-capital.flac'));
    if (createHash('sha256').update(fixture).digest('hex') !== FIXTURE_HASH) {
      throw new Error('The approved synthetic microphone fixture changed');
    }
    phase('fixture_verified');
    const version = await loginPage.request.get(app + '/_app/version.json');
    expect(version.ok()).toBe(true);
    expect((await version.json()).version).toBe(commit);
    phase('frontend_version_verified');

    phase('sign_in_started');
    let otherTabAudioFrames = 0;
    loginPage.on('websocket', socket => {
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string') return;
        try {
          if (JSON.parse(payload).type === 'assistant_speech_audio') otherTabAudioFrames += 1;
        } catch { /* The voice frames are JSON. */ }
      });
    });
    await loginToTestAccount(loginPage);
    phase('signed_in');
    // Sign-in cookies and the persisted client key remain in this browser
    // context. Only the new tab is allowed to produce published proof.
    const page = await loginPage.context().newPage();
    phase('second_tab_open');
    let typedFollowUpSent = false;
    observeVoiceDiagnostics(page, phase, () => typedFollowUpSent);
    const primaryTiming = BENCHMARK ? observeTextStream(page) : undefined;
    const recording = await installProofAudio(page, testInfo.outputPath('voice-proof-local'));
    phase('capture_ready');
    const timeline = createVideoProofRuntime(voiceProof, {
      device: 'web-laptop', attach: testInfo.attach.bind(testInfo),
    });
    // A real microphone never goes digitally silent: end of turn must come from
    // speech detection against a noise floor, not from the digital-silence path.
    await installRealVoicePlayback(page, fixture, undefined, { roomNoise: true });
    phase('microphone_adapter_ready');
    await page.goto(app + '/', { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page);
    phase('chat_ready');
    await saveModel(page, api);
    phase('model_saved');

    let concurrentTurn: (() => Promise<number>) | undefined;
    let backgroundContext: BrowserContext | undefined;
    if (BENCHMARK) {
      const account = getTestAccount(2);
      if (!account.email || account.email === getTestAccount().email) {
        throw new Error('The benchmark requires a second isolated browser test account');
      }
      const browser = page.context().browser();
      if (!browser) throw new Error('The benchmark requires a second browser context');
      const background: BrowserContext = await createIsolatedBrowserContext(browser, concurrentAccountState);
      backgroundContext = background;
      const textPage = await background.newPage();
      const textTiming = observeTextStream(textPage);
      await loginToTestAccount(textPage, undefined, undefined, { credentials: account });
      await waitForChatReady(textPage);
      await saveModel(textPage, api);
      concurrentTurn = async () => {
        try {
          const question = 'What is the capital of Italy? Reply in one short sentence.';
          await sendMessage(textPage, question);
          const input = textPage.getByTestId('message-user').filter({ hasText: question });
          const answer = await waitForAssistantMessage(textPage, { contains: /Rome/i, timeout: 35_000 });
          await expect(answer.getByTestId('generated-by')).toContainText(MODEL_NAME);
          const id = await input.getAttribute('data-message-id');
          if (!id) throw new Error('The concurrent text turn lacks its message identity');
          return await textTiming(id, 4_000);
        } finally {
          await background.close();
        }
      };
      await page.bringToFront();
    }
    let concurrentResult: Promise<number | null> | undefined;
    const active = page.getByTestId('voice-call-hangup');
    const hangup = async () => {
      if (await active.isVisible()) await active.click({ timeout: 4_000 });
    };
    await page.locator('[data-testid="voice-call-start"]:visible').click();
    const deadline = Date.now() + PAID_CALL_LIMIT_MS;
    let callOpen = true;
    let callDeadlineExpired = false;
    const forceHangup = setTimeout(() => {
      callDeadlineExpired = true;
      void hangup().catch(() => {}).finally(() => {
        if (callOpen && !page.isClosed()) void page.close().catch(() => {});
      });
    }, PAID_CALL_LIMIT_MS);
    const budget = () => {
      const left = deadline - Date.now();
      if (left <= 0 || callDeadlineExpired) throw new Error('The paid web voice call deadline expired');
      return left;
    };
    try {
      phase('call_start_clicked');
      const listening = page.getByTestId('voice-call-status-text').filter({ hasText: /Listening/ });
      const privacy = page.getByTestId('notification').filter({ hasText: 'Before your first voice call' });
      await expect(listening.or(privacy).first()).toBeVisible({ timeout: budget() });
      if (await privacy.isVisible()) {
        phase('privacy_prompt_seen');
        await privacy.getByRole('button', { name: 'Continue', exact: true }).click();
        phase('privacy_prompt_accepted');
      }
      await expect(listening).toBeVisible({ timeout: budget() });
      phase('listening');
      phase('mic_injection_started');
      concurrentResult = concurrentTurn?.().then(timing => timing, () => null);
      await page.evaluate(() => (window as unknown as {
        __omRealVoicePlayback: RealVoicePlayback;
      }).__omRealVoicePlayback.playQuestion());
      phase('mic_injection_complete');

      const heard = page.getByTestId('message-user').filter({ hasText: /capital of France/i });
      const reply = page.getByTestId('message-assistant').filter({ hasText: /Paris/i });
      await expect(heard).toHaveCount(1, { timeout: budget() });
      phase('final_transcript_visible');
      try {
        await expect(reply).toHaveCount(1, { timeout: budget() });
      } catch (error) {
        const answers = await page.getByTestId('message-assistant').count();
        phase(answers ? 'reply_without_expected_text' : 'reply_absent');
        throw error;
      }
      phase('reply_visible');
      await expect(reply.getByTestId('generated-by')).toContainText(MODEL_NAME, { timeout: budget() });
      const voiceId = await heard.getAttribute('data-message-id');
      const replyId = await reply.getAttribute('data-message-id');
      const chatId = new URL(page.url()).hash.match(/(?:^#|&)chat-id=([a-zA-Z0-9_-]+)/)?.[1];
      if (!voiceId || !replyId || !chatId) throw new Error('The spoken answer did not establish canonical chat identity');
      const first = await probeSnapshot(page);
      expect(first.stt).toHaveLength(1);
      expect(first.stt[0]).toMatchObject({ provider: 'mistral', model: 'voxtral-mini-transcribe-realtime-3-0' });
      const callId = first.stt[0].callId;
      expect(first.turns).toEqual([{ callId, messageId: voiceId }]);
      phase('reply_identity_verified');

      let timings: ReturnType<typeof qualifiedVoiceTiming> = null;
      await timeline.assert('assistant-audio', async () => {
        await expect.poll(async () => {
          const snapshot = await probeSnapshot(page);
          const owner = { callId, chatId, messageId: replyId, userMessageId: voiceId };
          for (const observation of voicePcmProgress(snapshot, owner)) phase(observation);
          timings = qualifiedVoiceTiming(snapshot, owner);
          return timings?.milestones.lastVoicedToPlaybackEndMs !== undefined;
        }, { timeout: budget(), message: 'The owned prose must play non-silent audio through its native end event' }).toBe(true);
      });
      const timing = timings as ReturnType<typeof qualifiedVoiceTiming>;
      if (!timing) throw new Error('Owned non-silent speech was not measured');
      if (timing.cueMs !== null) expect(timing.cueMs).toBeLessThanOrEqual(timing.substantiveMs);
      expect(otherTabAudioFrames).toBe(0);
      phase('pcm_verified');
      // Per-step latency of the spoken turn, kept in the progress receipt (the
      // only file this lane exports when a later step fails): measured audio
      // durations plus the server's stage marks (names and times only).
      phase.measure('last_voiced_to_cue_ms', timing.cueMs);
      phase.measure('last_voiced_to_answer_audio_ms', timing.substantiveMs);
      phase.server(await readServerMarks(page, api, voiceId));
      await timeline.checkpoint('audible-answer');
      budget();
      await hangup();
      callOpen = false;
      clearTimeout(forceHangup);
      await expect(active).toHaveCount(0);
      phase('call_ended');

      typedFollowUpSent = true;
      await sendMessage(page, FOLLOW_UP);
      phase('typed_sent');
      const typed = page.getByTestId('message-user').filter({ hasText: FOLLOW_UP });
      const typedReply = await waitForAssistantMessage(page, { contains: /Madrid/i, timeout: 35_000 })
        .catch(async (error: Error) => {
          // The job log hides Playwright output: classify the miss as a phase.
          const replies = await page.getByTestId('message-assistant').allInnerTexts();
          phase(replies.length < 2 ? 'typed_reply_absent' : 'typed_reply_without_expected_text');
          throw error;
        });
      phase('typed_reply_received');
      await expect(typed).toHaveCount(1);
      phase('typed_user_message_verified');
      await expect(typedReply.getByTestId('generated-by')).toContainText(MODEL_NAME);
      phase('typed_model_name_verified');
      expect(new URL(page.url()).hash).toContain('chat-id=' + chatId);
      phase('typed_same_chat_link_verified');
      const typedId = await typed.getAttribute('data-message-id');
      const typedReplyId = await typedReply.getAttribute('data-message-id');
      if (!typedId || !typedReplyId) throw new Error('The typed follow-up did not establish canonical message identity');
      const identities = [voiceId, replyId, typedId, typedReplyId];
      expect(new Set(identities).size).toBe(4);
      phase('typed_reply_visible');
      await timeline.assert('same-chat', async () => {
        let rowsState: EncryptedRowsState = 'http_error';
        try {
          await expect.poll(async () => (rowsState = await verifyEncryptedRows(page, api, chatId, identities)),
            { timeout: 20_000 }).toBe('ok');
        } catch (error) {
          phase(`encrypted_rows_${rowsState}` as VoicePhase);
          throw error;
        }
        phase('encrypted_rows_verified');
        await page.reload();
        await waitForChatReady(page);
        phase('reloaded_chat_ready');
        const turnNames = ['voice_question', 'voice_answer', 'typed_question', 'typed_answer'] as const;
        for (const [index, id] of identities.entries()) {
          const rendered = page.locator('.message-wrapper[data-message-id="' + id + '"]');
          try {
            await expect(rendered).toHaveCount(1);
          } catch (error) {
            const state = (await rendered.count()) === 0 ? 'missing' : 'duplicated';
            phase(`reloaded_${turnNames[index]}_${state}` as VoicePhase);
            throw error;
          }
        }
        phase('reloaded_identities_verified');
        await expect(heard).toContainText(/capital of France/i);
        await expect(reply).toContainText(/Paris/i);
        phase('reloaded_spoken_turn_verified');
        await expect(typed).toContainText(FOLLOW_UP);
        await expect(page.locator('.message-wrapper[data-message-id="' + typedReplyId + '"]')).toContainText(/Madrid/i);
        phase('reloaded_chat_verified');
      });
      await timeline.checkpoint('saved-turns');

      const concurrentTextFirstTokenMs = await concurrentResult;
      const followUpFirstTokenMs = await primaryTiming?.(typedId, 4_000);
      const load = BENCHMARK ? {
        workerProfile: BENCHMARK, concurrentTextFirstTokenMs, followUpFirstTokenMs,
        requests: 3, errors: concurrentTextFirstTokenMs === null ? 1 : 0,
      } : {};
      const artifact = testInfo.outputPath('real-web-voice-timing.json');
      writeFileSync(artifact, JSON.stringify({ sourceCommit: commit, lastVoicedToCueMs: timing.cueMs,
        lastVoicedToSubstantiveMs: timing.substantiveMs, sampleRate: timing.sampleRate, sameEncryptedChat: true,
        ...timing.milestones, ...load }));
      await testInfo.attach('real-web-voice-timing', { path: artifact, contentType: 'application/json' });
      phase('timing_written');
    } finally {
      clearTimeout(forceHangup);
      if (callOpen) await hangup().catch(() => {});
      await backgroundContext?.close();
    }

    await timeline.attach();
    phase('mux_started');
    const videos = await recording.finish();
    expect(videos).toEqual([path.join(recording.dir, 'video-0-with-audio.webm')]);
    const proof = testInfo.outputPath('signed-in-voice-with-audio.webm');
    renameSync(videos[0], proof);
    phase('mux_finished');
    await testInfo.attach('signed-in-voice-with-audio', { path: proof, contentType: 'video/webm' });
    phase('passed');
}

async function exerciseText({ page: loginPage }: { page: Page }, testInfo: TestInfo) {
  test.setTimeout(300_000);
  const phase = recordVoiceProgress(testInfo.outputPath('real-web-voice-progress.json'));
  const { app, api, commit } = exactVoiceProofRuntime();
  phase('runtime_verified');
  const account = getTestAccount(2);
  if (!account.email || account.email === getTestAccount().email) {
    throw new Error('The benchmark requires two isolated test accounts');
  }
  const browser = loginPage.context().browser();
  if (!browser) throw new Error('The benchmark requires a second browser context');
  const second: BrowserContext = await createIsolatedBrowserContext(browser, concurrentAccountState);
  try {
    await loginToTestAccount(loginPage);
    await loginToTestAccount(await second.newPage(), undefined, undefined, { credentials: account });
    phase('signed_in');
    const pages = [await loginPage.context().newPage(), await second.newPage()];
    const timers = pages.map(observeTextStream);
    // Prime the authenticated transports while each new tab is foregrounded.
    // The measured turns below still start as concurrent pairs.
    for (const page of pages) {
      await page.bringToFront();
      await page.goto(app + '/', { waitUntil: 'domcontentloaded' });
      await waitForChatReady(page);
      await saveModel(page, api);
    }
    phase('model_saved');
    const rounds = [
      [['France', 'Paris'], ['Italy', 'Rome']],
      [['Spain', 'Madrid'], ['Japan', 'Tokyo']],
      [['Canada', 'Ottawa'], ['Portugal', 'Lisbon']],
    ];
    const firstTokenMs: (number | null)[] = [];
    for (const questions of rounds) {
      const results = await Promise.allSettled(pages.map(async (page, index) => {
        const [country, capital] = questions[index];
        const question = `What is the capital of ${country}? Reply in one short sentence.`;
        await sendMessage(page, question);
        const user = page.getByTestId('message-user').filter({ hasText: question });
        const id = await user.getAttribute('data-message-id');
        if (!id) throw new Error('The text turn lacks its message identity');
        const answer = await waitForAssistantMessage(page, { contains: new RegExp(capital, 'i'), timeout: 35_000 });
        await expect(answer.getByTestId('generated-by')).toContainText(MODEL_NAME);
        return timers[index](id, 4_000);
      }));
      firstTokenMs.push(...results.map(result => result.status === 'fulfilled' ? result.value : null));
    }
    const artifact = testInfo.outputPath('worker-text-timing.json');
    writeFileSync(artifact, JSON.stringify({
      sourceCommit: commit, workerProfile: BENCHMARK, firstTokenMs,
      requests: firstTokenMs.length, errors: firstTokenMs.filter(value => value === null).length,
    }));
    phase('timing_written');
    await testInfo.attach('worker-text-timing', { path: artifact, contentType: 'application/json' });
    const video = pages[0].video();
    await pages[0].close();
    if (!video) throw new Error('CI did not record the benchmark');
    const proof = testInfo.outputPath('worker-text.webm');
    await video.saveAs(proof);
    await testInfo.attach('worker-text', { path: proof, contentType: 'video/webm' });
    phase('passed');
  } finally {
    await second.close();
  }
}

// Ten spoken questions, each in its own call, at laptop and at phone size.
const callState = declareTestState({
  auth: 'Isolated CI account signs in with password and TOTP', browserStorage: 'fresh',
  account: 'Fresh account of this isolated run', chat: 'Every spoken question starts a new chat',
  notifications: 'Fresh account defaults', securityReminders: 'Handled by the shared sign-in helper',
});

/** Why a call stayed silent: how much sound reached the browser, and the last steps the server took. */
async function recordLostCall(page: Page, api: string, record: (mark: string, value: number) => void) {
  const snapshot = await probeSnapshot(page).catch(() => null);
  const turn = snapshot?.turns[0];
  if (!snapshot || !turn) return;
  record('lost_sounds', snapshot.output.length);
  record('lost_wire', snapshot.proseWire?.length ?? 0);
  const marks = await readServerMarks(page, api, turn.messageId).catch(() => null);
  const steps = Object.entries(marks ?? {}).sort(([, a], [, b]) => b - a).slice(0, 7);
  for (const [mark, at] of steps) record(mark.replace(/^voice_/, ''), at - (snapshot.inputEndEpochMs ?? at));
}

async function tenSpokenQuestions({ page: first }: { page: Page }, testInfo: TestInfo) {
  test.setTimeout(25 * 60_000);
  const phase = recordVoiceProgress(testInfo.outputPath('real-web-voice-progress.json'));
  const { app, api, commit } = exactVoiceProofRuntime();
  phase('runtime_verified');
  const browser = first.context().browser();
  if (!browser) throw new Error('The ten questions need their own browser contexts');
  if (ENGINE_CASES.has(CASE_TITLE)) wantPictures(ROOT);
  const videos: string[] = [];
  const quality = QUALITY_VOICE_CASES.has(CASE_TITLE) ? loadQualityQuestions() : null;
  const items = quality ?? SPOKEN_QUESTIONS.map((question, index) => ({ ...question, clip: path.join(ROOT,
    `scripts/fixtures/ten-spoken-questions/q${String(index + 1).padStart(2, '0')}.flac`) }));
  const record = quality ? limitedMarks((name, value) => phase.question(name, value)) : phase.question;
  const judged: SavedAnswer[] = [];
  let sample: ReturnType<typeof qualifiedVoiceTiming> = null;
  let measured = 0;
  let byEngine = 0;
  let answeredByEngine = 0;
  let pictures = 0;
  let saved = 0;
  let charged = 0;
  for (const [tag, viewport, mobile] of ([['l', { width: 1280, height: 800 }, false], ['p', { width: 390, height: 844 }, true]] as const).slice(0, quality ? 1 : 2)) {
    const context: BrowserContext = await createIsolatedBrowserContext(browser, callState, {
      viewport, isMobile: mobile, hasTouch: mobile, permissions: ['microphone'],
      recordVideo: { dir: testInfo.outputPath(`calls-${tag}`), size: viewport },
    });
    const account: Page = await context.newPage();
    await loginToTestAccount(account);
    phase('signed_in');
    await saveModel(account, api);
    await acceptVoiceNotice(account, api);
    const answered: { name: string; ok: number; state: number; chatId: string; turn: string[] }[] = [];
    for (const [index, question] of items.entries()) {
      const name = `voice_q${String(index + 1).padStart(2, '0')}${tag}_`;
      // The step a call stopped at, so a failed call is counted and never hidden.
      let step = 1;
      const page = await context.newPage();
      const recording = await installProofAudio(page, testInfo.outputPath(`sound-${tag}-${index + 1}`));
      try {
        const clip = readFileSync(question.clip);
        await installRealVoicePlayback(page, clip, undefined, { roomNoise: true });
        await openStartPage(page, app);
        step = 2;
        await startSpokenCall(page);
        step = 3;
        await page.evaluate(() => (window as unknown as { __omRealVoicePlayback: RealVoicePlayback }).__omRealVoicePlayback.playQuestion());
        let timing: ReturnType<typeof qualifiedVoiceTiming> = null;
        let owner = { callId: '', chatId: '', messageId: '', userMessageId: '' };
        let inputEnd = 0;
        await expect.poll(async () => {
          const snapshot = await probeSnapshot(page);
          const turn = snapshot.turns[0];
          if (!turn) return false;
          step = Math.max(step, 4);
          const spoken = snapshot.proseSources.find(item => item.identity.callId === turn.callId);
          if (!spoken) return false;
          step = Math.max(step, 5);
          owner = { callId: turn.callId, chatId: spoken.identity.chatId, messageId: spoken.identity.messageId, userMessageId: turn.messageId };
          inputEnd = snapshot.inputEndEpochMs ?? 0;
          timing = qualifiedVoiceTiming(snapshot, owner);
          return timing !== null;
        }, { timeout: 60_000, intervals: [250] }).toBe(true);
        step = 6;
        const result = timing as ReturnType<typeof qualifiedVoiceTiming>;
        if (!result) throw new Error('The spoken answer was not measured');
        record(name + 'answer', result.substantiveMs);
        record(name + 'cue', result.cueMs);
        measured += 1;
        sample ??= result;
        await expect.poll(async () => (await probeSnapshot(page)).output.some(span => span.ended !== undefined),
          { timeout: 45_000 }).toBe(true).catch(() => {});
        let right: boolean;
        let written: { answer: string; model: string | null } | null = null;
        if (quality) {
          await page.getByTestId('tl-call-grab').click();
          written = await readFinishedAnswer(page);
          right = written.answer.length > 0;
        } else right = await conversationShows(page, question as { heard: RegExp; answer: RegExp });
        const marks = await readServerMarks(page, api, owner.userMessageId) ?? {};
        const after = (mark: string) => marks[mark] === undefined ? null : marks[mark] - inputEnd;
        const engine = marks.voice_direct_answer_enqueued !== undefined;
        if (engine) byEngine += 1;
        for (const [step, mark] of Object.entries(engine ? ENGINE_STEPS : ORDINARY_STEPS)) record(name + step, after(mark));
        const handed = Object.entries(HANDOVER_STEPS).filter(([, mark]) => marks[mark] !== undefined);
        if (engine && !handed.length) {
          answeredByEngine += 1;
          if (marks.voice_direct_picture_written !== undefined) pictures += 1;
          record(name + 'picture', after('voice_direct_picture_written'));
          if (written?.answer.includes('answer_picture')) throw new Error('The data of a picture was shown');
        }
        // Only the quality case has room in its receipt for the handover times.
        if (quality && engine) for (const [step, mark] of handed) record(name + step, after(mark));
        if (!engine) {
          const left = Object.keys(marks).find(mark => STEPPED_ASIDE.test(mark));
          if (left) record(name + left.replace('voice_direct_', 'why_'), after(left));
          record(name + 'main', await mainAnswerMs(page, await probeSnapshot(page), owner, result.substantiveMs, after('voice_tts_second_text'),
            marks.voice_call_opening_enqueued !== undefined));
        }
        if (quality && written) {
          // Synthetic questions only: the answers are test results and never committed.
          const heard = await page.getByTestId('tl-conversation-user').last().innerText({ timeout: 5_000 }).catch(() => '');
          judged.push({ id: (question as { id: string }).id, path: !engine ? 'ordinary' : handed.length ? 'handed over' : 'engine', heard: heard.trim(),
            firstSpoken: firstSentence(written.answer), ...written });
        }
        await hangUp(page, 4_000);
        const turn = [owner.userMessageId, owner.messageId];
        let state = 1;
        const stored = await expect.poll(async () => (state = await storedState(page, api, owner.chatId, turn)), { timeout: 20_000 }).toBe(0)
          .then(() => true, () => false);
        if (stored) saved += 1;
        answered.push({ name, ok: (right ? 1 : 0) + (stored ? 2 : 0), state: stored ? 0 : state, chatId: owner.chatId, turn });
      } catch {
        record(name + 'stopped_at', step);
        await recordLostCall(page, api, (mark, value) => record(name + mark, value));
      }
      await hangUp(page, 1_000).catch(() => {});
      videos.push(...await recording.finish());
    }
    // Read after all calls of this device, so a late second charge is seen too.
    for (const { name, ok, state, chatId, turn } of answered) {
      const once = await expect.poll(() => answerCharges(account, api, chatId, turn), { timeout: 24_000, intervals: [1_000, 6_000] }).toBe(1).then(() => true, () => false);
      if (once) charged += 1;
      // 1: the expected words are in question and answer. 2: stored encrypted, once. 4: charged once.
      // A turn that was not stored in time still fails. Tens: what was there instead (storedState). 100: it is complete by now.
      const late = state && await storedState(account, api, chatId, turn) === 0 ? 100 : 0;
      record(name + 'ok', ok + (once ? 4 : 0) + state * 10 + late);
    }
    await context.close();
  }
  if (quality) saveAnswers(testInfo.outputPath('quality-answers.json'), judged);
  if (!sample || measured < (quality ? 1 : 10)) throw new Error('Fewer than ten spoken answers were measured');
  // Without this, a missing engine would pass as a measurement of the ordinary path.
  if (ENGINE_CASES.has(CASE_TITLE) && byEngine * 2 < measured) throw new Error('The voice engine spoke fewer than half of the answers');
  if (ENGINE_CASES.has(CASE_TITLE) && pictures * 2 < answeredByEngine) throw new Error('Fewer than half of the answers came with a picture');
  // The receipt admits this identity only when every measured call was stored encrypted.
  if (saved !== measured) throw new Error('A measured spoken answer was not stored encrypted exactly once');
  if (charged !== measured) throw new Error('A measured spoken answer was not charged exactly once');
  const artifact = testInfo.outputPath('real-web-voice-timing.json');
  writeFileSync(artifact, JSON.stringify({ sourceCommit: commit, lastVoicedToCueMs: sample.cueMs,
    lastVoicedToSubstantiveMs: sample.substantiveMs, sampleRate: sample.sampleRate, sameEncryptedChat: true }));
  phase('timing_written');
  const proof = testInfo.outputPath('signed-in-voice-with-audio.webm');
  const size = 'scale=1280:844:force_original_aspect_ratio=decrease,pad=1280:844:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=15';
  const joined = spawnSync('ffmpeg', ['-v', 'error', '-y', ...videos.flatMap(file => ['-i', file]), '-filter_complex',
    videos.map((_, i) => `[${i}:v]${size}[v${i}];[${i}:a]aresample=48000,aformat=channel_layouts=mono[a${i}];`).join('')
      + videos.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${videos.length}:v=1:a=1[v][a]`,
    '-map', '[v]', '-map', '[a]', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '900k', '-c:a', 'libopus', proof],
  { timeout: 10 * 60_000 });
  if (joined.status !== 0) renameSync(videos[0], proof);
  phase('mux_finished');
  phase('passed');
}

/** Follow-ups, talking over the answer, mute and a bad connection, one call per scene; every failed scene is reported at the end. */
async function conversations({ page: first }: { page: Page }, testInfo: TestInfo) {
  test.setTimeout(40 * 60_000);
  const phase = recordVoiceProgress(testInfo.outputPath('real-web-voice-progress.json'));
  const { app, api, commit } = exactVoiceProofRuntime();
  phase('runtime_verified');
  const browser = first.context().browser();
  if (!browser) throw new Error('The conversations need their own browser contexts');
  wantPictures(ROOT);
  await runConversations({ browser, testInfo, app, api, commit, state: callState, saveModel: page => saveModel(page, api),
    marks: (page, id) => readServerMarks(page, api, id),
    record: limitedMarks((name, value) => phase.question(name, value)) }, CASE_TITLE === PAIRS_CASE ? PAIRS : undefined);
  phase('timing_written');
  phase('mux_finished');
  phase('passed');
}

/** Ten calls in a row, each heard to its end and with its picture; a single silent one fails the case. */
async function safariCalls({ page }: { page: Page }, testInfo: TestInfo) {
  test.setTimeout(40 * 60_000);
  const phase = recordVoiceProgress(testInfo.outputPath('real-web-voice-progress.json'));
  const { api } = exactVoiceProofRuntime();
  phase('runtime_verified');
  await page.close();
  wantPictures(ROOT);
  await runSafariCalls(testInfo, { saveModel: target => saveModel(target, api),
    step: phase, record: limitedMarks((name, value) => phase.question(name, value)) });
  phase('timing_written');
  phase('passed');
}

/** The same questions typed into a new chat each, saved the same way so the judge sees no path. */
async function typedQualityQuestions({ page }: { page: Page }, testInfo: TestInfo) {
  test.setTimeout(25 * 60_000);
  const phase = recordVoiceProgress(testInfo.outputPath('real-web-voice-progress.json'));
  const { app, api } = exactVoiceProofRuntime();
  phase('runtime_verified');
  await loginToTestAccount(page);
  phase('signed_in');
  await saveModel(page, api);
  const record = limitedMarks((name, value) => phase.question(name, value));
  const judged: SavedAnswer[] = [];
  for (const [index, question] of loadQualityQuestions().entries()) {
    await page.goto(app + '/', { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page);
    const started = Date.now();
    const card = await sendAsNewCard(page, await writeQuestion(page, question.text));
    await openConversation(page, card);
    const answer = await readAnswer(page, 90_000);
    record(`voice_t${String(index + 1).padStart(2, '0')}_typed_answer`, Date.now() - started);
    judged.push({ id: question.id, path: 'typed', heard: question.text, firstSpoken: null, answer, model: MODEL_ID });
  }
  saveAnswers(testInfo.outputPath('quality-answers.json'), judged);
  phase('passed');
}

if (TEXT_ONLY && BENCHMARK === 'baseline') {
  // contract-test: tooling
  test('worker benchmark text baseline', exerciseText);
} else if (TEXT_ONLY && BENCHMARK === 'lite') {
  // contract-test: tooling
  test('worker benchmark text lite', exerciseText);
} else if (TEXT_ONLY && BENCHMARK === 'standard') {
  // contract-test: tooling
  test('worker benchmark text standard', exerciseText);
} else if (BENCHMARK === 'baseline') {
  // contract-test: tooling
  test('worker benchmark baseline', exerciseVoice);
} else if (BENCHMARK === 'lite') {
  // contract-test: tooling
  test('worker benchmark lite', exerciseVoice);
} else if (BENCHMARK === 'standard') {
  // contract-test: tooling
  test('worker benchmark standard', exerciseVoice);
} else if (CASE_TITLE === PRODUCTION_PATH_CASE) {
  // The same turn with the dev-only warm chat transport off, as production runs it.
  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts,video-call.audio.spoken-rich-response,video-call.audio.complete-turn-admission,video-call.audio.authenticated-playback-socket,assistant-speech.safety.provider-after-approval
  test(PRODUCTION_PATH_CASE, exerciseVoice);
} else if (CASE_TITLE === SPOKEN_QUESTIONS_CASE) {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts,video-call.audio.spoken-rich-response
  test(SPOKEN_QUESTIONS_CASE, tenSpokenQuestions);
} else if (QUALITY_VOICE_CASES.has(CASE_TITLE)) {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts,video-call.audio.spoken-rich-response
  test(CASE_TITLE, tenSpokenQuestions);
} else if (CASE_TITLE === QUALITY_TYPED_CASE) {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts
  test(QUALITY_TYPED_CASE, typedQualityQuestions);
} else if (CASE_TITLE === CONVERSATIONS_CASE) {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts,video-call.audio.spoken-rich-response
  test(CONVERSATIONS_CASE, conversations);
} else if (CASE_TITLE === PAIRS_CASE) {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff,video-call.audio.spoken-rich-response
  test(PAIRS_CASE, conversations);
} else if (CASE_TITLE === SAFARI_CASE) {
  // contract-test: supporting surface=gui.web assertions=video-call.audio.spoken-rich-response,video-call.audio.intentional-interruption
  test(SAFARI_CASE, safariCalls);
} else if (CASE_TITLE === VOICE_ENGINE_CASE) {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts,video-call.audio.spoken-rich-response,assistant-speech.safety.provider-after-approval
  test(VOICE_ENGINE_CASE, tenSpokenQuestions);
} else {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts,video-call.audio.spoken-rich-response,video-call.audio.complete-turn-admission,video-call.audio.authenticated-playback-socket,assistant-speech.safety.provider-after-approval
  test('a real signed-in web voice turn plays audible speech and keeps its encrypted chat for the typed follow-up', exerciseVoice);
}
