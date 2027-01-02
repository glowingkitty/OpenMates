import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { installProofAudio, proofAudioLaunchArgs } from './helpers/proof-audio';
import { installRealVoicePlayback, qualifiedVoiceTiming, voicePcmProgress, type RealVoicePlayback } from './helpers/real-voice-playback';

/* eslint-disable @typescript-eslint/no-require-imports -- These shared Playwright helpers use CommonJS. */
const {
  allowE2bUpload, loginToTestAccount, sendMessage, waitForAssistantMessage, waitForChatReady,
} = require('./helpers/chat-test-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');

// Coding turns use the complex test tier, every other turn the simple one.
const SIMPLE_MODEL = realInferenceModel('simple');
const COMPLEX_MODEL = realInferenceModel('complex');
const { closeFullscreen, openFullscreen } = require('./helpers/embed-test-helpers');
/* eslint-enable @typescript-eslint/no-require-imports */

const cases = {
  simple: { speech: 'How are you today', answer: /well|great|good|ready|thank/i },
  search: { speech: 'Search for the official Berlin Zoo website and give me its web address', answer: /Berlin Zoo|Zoo Berlin/i },
  coding: { speech: 'Create a file called menu dot H T M L in this project with a blue heading that says dinner',
    answer: /menu\.html/i },
  overview: { speech: 'Give me an overview of my chats', answer: /garden party/i },
  interrupt: { speech: 'Tell me the story of the moon landing in five detailed sentences', answer: /moon|lunar/i },
  hangup: { speech: 'Search for the official website of Berlin Zoo and tell me its address', answer: /Hardenbergplatz/i },
} as const;
type Scenario = keyof typeof cases;

test.use({
  permissions: ['microphone'],
  launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }), ignoreDefaultArgs: ['--mute-audio'] },
});
test.describe.configure({ retries: 0 });

function speechFixture(info: TestInfo, file: string, text: string): Buffer {
  const output = info.outputPath(file);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `flite=text=${text}:voice=slt`,
    '-ar', '24000', output]);
  return readFileSync(output);
}

function probe(page: Page) {
  return page.evaluate(() => (window as unknown as { __omRealVoicePlayback: RealVoicePlayback })
    .__omRealVoicePlayback.snapshot());
}

function deliveryDiagnostics(snapshot: ReturnType<RealVoicePlayback['snapshot']>, callId: string, userId: string) {
  const admission = snapshot.admissionFrames?.find(mark => mark.callId === callId && mark.userMessageId === userId);
  const delivery = snapshot.deliveryFrames?.filter(mark => mark.callId === callId && mark.userMessageId === userId)
    .map(mark => ({
      phase: mark.phase,
      preparation: mark.preparation,
      sinceSpeechEndMs: snapshot.input
        ? Math.round((mark.frame - snapshot.input.last) * 1000 / snapshot.sampleRate) : null,
    }));
  return { deferredProjectContext: admission?.deferredProjectContext, delivery };
}

function watchTurn(page: Page) {
  const turns = new Map<string, { started: boolean; final: boolean; assistantId: string }>();
  const interruptions: string[] = [];
  const postprocessedChats = new Set<string>();
  const typedAdmissions: { chatId: string; content: string }[] = [];
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('chat_turn_admit')) return;
      let frame;
      try { frame = JSON.parse(payload); } catch { return; }
      const event = frame.payload;
      const message = event?.inference_request?.message;
      if (frame.type === 'chat_turn_admit' && message?.voice_mode !== true &&
          typeof message?.content === 'string' && typeof event?.chat_id === 'string') {
        typedAdmissions.push({ chatId: event.chat_id, content: message.content });
      }
    });
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let frame;
      try { frame = JSON.parse(payload); } catch { return; }
      if (frame.type === 'audio.interrupted' && frame.scope === 'playback') {
        interruptions.push(frame.user_message_id);
      }
      const event = frame.payload;
      // Clients with metadata recovery receive the generated summary sealed in
      // a separate job. Completion still follows the recent-work index write.
      if (frame.type === 'post_processing_completed' && typeof event?.chat_id === 'string') {
        postprocessedChats.add(event.chat_id);
      }
      const user = event?.user_message_id;
      if (typeof user !== 'string') return;
      const turn = turns.get(user) ?? { started: false, final: false, assistantId: '' };
      if (frame.type === 'ai_task_initiated') turn.started = true;
      if (frame.type === 'ai_message_update' && typeof event.message_id === 'string') {
        turn.assistantId = event.message_id;
        // A tool can end one stream while the same answer is still working.
        // Match the chat client and wait for the terminal continuation.
        const deferred = event.awaiting_async_skill_continuation === true &&
          !event.interrupted_by_revocation && !event.interrupted_by_soft_limit && !event.rejection_reason;
        turn.final = turn.final || (event.is_final_chunk === true && !deferred);
      }
      turns.set(user, turn);
    });
  });
  return { turns, interruptions, postprocessedChats, typedAdmissions };
}

async function readServerMarks(page: Page, origin: string, id: string) {
  return page.evaluate(async ({ origin, id }) => {
    const response = await fetch(origin + '/v1/debug/turn-timeline/' + encodeURIComponent(id), {
      credentials: 'include', cache: 'no-store',
    });
    if (!response.ok) return null;
    return (await response.json()).marks as Record<string, number>;
  }, { origin, id });
}

async function openProjectChat(
  page: Page, monitor: ReturnType<typeof watchTurn>, projectId: string, writable: boolean,
  prompt = 'Please confirm that this is the Project chat in a short sentence.',
) {
  await page.goto('/#project-id=' + encodeURIComponent(projectId), { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('project-workspace-header')).toBeVisible({ timeout: 25_000 });
  await page.getByTestId('project-tab-folders').click({ timeout: 10_000 });
  await page.getByTestId('project-folder-create-menu-button').click({ timeout: 10_000 });
  await page.getByTestId('project-create-chat').click({ timeout: 10_000 });
  await page.getByTestId('message-field').click({ timeout: 10_000 });
  const access = page.getByTestId('message-editor').getByTestId('project-access-chip');
  if (writable && await access.getAttribute('data-project-access-mode') === 'read') await access.click();
  await expect(access).toHaveAttribute('data-project-access-mode', writable ? 'read_write' : 'read');
  if (writable) await allowE2bUpload(page);
  const priorAdmissions = monitor.typedAdmissions.length;
  await sendMessage(page, ` ${prompt}`, undefined, undefined, 'voice-project-context', { preserveExistingContent: true });
  const admittedChat = () => monitor.typedAdmissions.slice(priorAdmissions)
    .find(frame => frame.content.includes(prompt))?.chatId ?? '';
  await expect.poll(admittedChat, { timeout: 15_000 }).toMatch(/^[a-zA-Z0-9_-]+$/);
  const chatId = admittedChat();
  if (new URL(page.url()).hash !== `#chat-id=${chatId}`) {
    await page.goto('/#chat-id=' + encodeURIComponent(chatId), { waitUntil: 'domcontentloaded' });
  }
  await expect(page.getByTestId('message-user').filter({ hasText: prompt })).toHaveCount(1, { timeout: 25_000 });
  await waitForAssistantMessage(page, { timeout: 45_000 });
  await expect(page.getByTestId('focus-pill')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByTestId('message-assistant').last()).toHaveAttribute('data-streaming', 'false', { timeout: 45_000 });
}

for (const [name, scenario] of Object.entries(cases) as [Scenario, typeof cases[Scenario]][]) {
  // contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff,video-call.audio.authenticated-playback-socket,assistant-speech.playback.fast-call-order,chat-awareness.project-focus.metadata-awareness
  test(`signed-in voice path · ${name}`, async ({ page: signIn }, info) => {
    test.setTimeout(180_000);
    const app = new URL(process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:5173');
    const api = new URL(process.env.PLAYWRIGHT_TEST_API_URL || 'http://localhost:8000');
    const revision = process.env.BUILD_COMMIT_SHA;
    const mode = process.env.FAST_VOICE_PROOF_MODE;
    requireRealInference('Fast voice signed-in proof', app.origin);
    if (process.env.OPENMATES_CI_ISOLATED !== '1' || !revision || !/^[a-f0-9]{40}$/.test(revision)
        || !['baseline', 'fast'].includes(mode || '') || api.origin !== 'http://localhost:8000') {
      throw new Error('The proof requires an isolated backend, an exact revision and an explicit voice mode');
    }
    const version = await signIn.request.get(new URL('/_app/version.json', app).href);
    // The self-host Docker build uses SvelteKit's generated version. The runner
    // reads it from the image it built from this exact source before serving it.
    expect((await version.json()).version).toBe(process.env.FAST_VOICE_WEB_BUILD_VERSION || revision);
    const audioOnSignedInTab = new Set<string>();
    signIn.on('websocket', socket => {
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string' || !payload.includes('assistant_speech_audio')) return;
        let frame;
        try { frame = JSON.parse(payload); } catch { return; }
        if (frame.type === 'assistant_speech_audio' && typeof frame.payload?.voice_call_id === 'string'
            && frame.payload.audio_data) {
          audioOnSignedInTab.add(frame.payload.voice_call_id);
        }
      });
    });
    await loginToTestAccount(signIn);
    // Let the login tab finish the real account and transport startup before
    // opening the clean recording tab that restores that same session.
    await waitForChatReady(signIn);
    const page = await signIn.context().newPage();
    const audio = await installProofAudio(page, info.outputPath('audio'));
    const monitor = watchTurn(page);
    const projectId = name === 'coding' ? process.env.FAST_VOICE_EDIT_PROJECT
      : name === 'overview' ? process.env.FAST_VOICE_OVERVIEW_PROJECT : undefined;
    const editName = ['menu', 'recipes', 'supper'][info.repeatEachIndex % 3];
    const answer = name === 'coding' ? new RegExp(`\\b${editName}\\.html\\b`, 'i') : scenario.answer;
    const first = speechFixture(info, 'voice.wav', name === 'coding'
      ? `Create a file called ${editName} dot H T M L in this project with a blue heading that says dinner`
      : scenario.speech);
    const second = name === 'interrupt' ? speechFixture(info, 'interruption.wav', 'Wait please tell me the capital of Italy instead') : undefined;
    await installRealVoicePlayback(page, first, second);
    const hangup = page.getByTestId('voice-call-hangup');
    let activeTurn: { callId: string; userId: string; chatId: string } | undefined;
    try {
      await page.goto(app.href);
      await waitForChatReady(page);
      const model = (name === 'coding' ? COMPLEX_MODEL : SIMPLE_MODEL).cliId;
      const modelSaved = await page.evaluate(async ({ origin, model }) => {
        const response = await fetch(origin + '/v1/settings/ai-model-defaults', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            default_ai_model_simple: model, default_ai_model_complex: model, default_ai_model_most_demanding: model,
          }),
        });
        return response.ok;
      }, { origin: api.origin, model });
      expect(modelSaved).toBe(true);
      if (name === 'coding' || name === 'overview') {
        if (!projectId) throw new Error('The isolated Project fixture is missing');
        if (name === 'overview') {
          // Populate the recent-work index through an actual authorized Project
          // Focus turn. A Project folder link alone does not grant chat awareness.
          await openProjectChat(page, monitor, projectId, false,
            'The garden party is on Saturday and the lights are ready. Please confirm this update.');
          const seedChat = new URL(page.url()).hash.match(/(?:^#|&)chat-id=([a-zA-Z0-9_-]+)/)?.[1];
          expect(seedChat).toBeTruthy();
          // A rendered answer can precede its recent-work summary. Wait for
          // ordinary postprocessing delivery before opening the overview chat.
          await expect.poll(() => monitor.postprocessedChats.has(seedChat!), {
            timeout: 30_000, message: 'the authorized source chat must finish postprocessing',
          }).toBe(true);
        }
        await openProjectChat(page, monitor, projectId, name === 'coding');
      }
      await page.locator('[data-testid="voice-call-start"]:visible').click({ timeout: 15_000 });
      const consent = page.getByTestId('notification').filter({ hasText: 'Before your first voice call' });
      const listening = page.getByTestId('voice-call-status-text').filter({ hasText: /Listening/ });
      await expect(consent.or(listening).first()).toBeVisible({ timeout: 20_000 });
      if (await consent.isVisible()) await consent.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(listening).toBeVisible({ timeout: 20_000 });
      await page.evaluate(() => (window as unknown as { __omRealVoicePlayback: RealVoicePlayback })
        .__omRealVoicePlayback.playQuestion());
      await expect.poll(async () => (await probe(page)).turns.length, { timeout: 20_000 }).toBe(1);
      const [{ callId, messageId: userId }] = (await probe(page)).turns;
      const chatId = new URL(page.url()).hash.match(/(?:^#|&)chat-id=([a-zA-Z0-9_-]+)/)?.[1];
      expect(chatId).toBeTruthy();
      activeTurn = { callId, userId, chatId: chatId! };
      if (name === 'hangup') {
        if (mode === 'fast') {
          await expect.poll(async () => (await probe(page)).admissionFrames?.some(mark =>
            mark.callId === callId && mark.chatId === chatId && mark.userMessageId === userId && mark.ackFrame !== undefined,
          ), { timeout: 25_000 }).toBe(true);
        } else {
          await expect.poll(() => monitor.turns.get(userId)?.started, { timeout: 25_000 }).toBe(true);
        }
        expect(monitor.turns.get(userId)?.final ?? false).toBe(false);
        await hangup.click();
        await expect(hangup).toBeHidden();
      }
      if (name === 'interrupt') {
        await expect.poll(async () => {
          const assistantId = monitor.turns.get(userId)?.assistantId;
          return !!assistantId && !!qualifiedVoiceTiming(await probe(page), { callId, chatId: chatId!, messageId: assistantId, userMessageId: userId });
        }, { timeout: 55_000 }).toBe(true);
        await page.evaluate(() => (window as unknown as { __omRealVoicePlayback: RealVoicePlayback })
          .__omRealVoicePlayback.playInterruption?.());
        await expect.poll(() => monitor.interruptions.length, { timeout: 18_000 }).toBe(1);
        await expect(page.getByTestId('message-assistant').last()).toContainText(/Rome/i, { timeout: 60_000 });
      }
      await expect.poll(() => monitor.turns.get(userId)?.final, { timeout: 90_000 }).toBe(true);
      const assistantId = monitor.turns.get(userId)!.assistantId;
      const reply = page.getByTestId('message-assistant').and(page.locator(`[data-message-id="${assistantId}"]`));
      await expect(reply).toHaveCount(1);
      const timing = async () => qualifiedVoiceTiming(await probe(page), {
        callId, chatId: chatId!, messageId: assistantId, userMessageId: userId,
      });
      if (name !== 'hangup' && name !== 'interrupt') {
        await expect.poll(async () => (await timing())?.milestones.lastVoicedToPlaybackEndMs, { timeout: 40_000 })
          .toBeGreaterThan(0);
      }
      const timingSnapshot = await probe(page);
      const timings = qualifiedVoiceTiming(timingSnapshot, {
        callId, chatId: chatId!, messageId: assistantId, userMessageId: userId,
      });
      const serverMarks = await readServerMarks(page, api.origin, userId);
      expect(audioOnSignedInTab.has(callId), 'another signed-in tab must receive no call audio bytes').toBe(false);
      if (mode === 'fast' && (name === 'coding' || name === 'overview')) {
        expect.soft(serverMarks?.api_admit_atomic_personal_voice,
          'the isolated saved Project call must use the exact encrypted Personal voice transaction').toBeGreaterThan(0);
        expect.soft(timingSnapshot.admissionFrames?.some(mark =>
          mark.callId === callId && mark.userMessageId === userId && mark.deferredProjectContext === true,
        ), 'an active Project call must admit before its detailed context is sent').toBe(true);
      }
      const result = info.outputPath('voice-timing.json');
      writeFileSync(result, JSON.stringify({ revision, mode, scenario: name,
        timing: timings?.milestones ?? null, inputEndEpochMs: timingSnapshot.inputEndEpochMs, serverMarks,
        ...deliveryDiagnostics(timingSnapshot, callId, userId),
        latencyExperiment: process.env.FAST_VOICE_LATENCY_EXPERIMENT || undefined,
      }));
      await info.attach('voice timing', { path: result, contentType: 'application/json' });
      if (mode === 'fast' && name !== 'hangup' && name !== 'interrupt') {
        expect.soft(timings?.milestones.lastVoicedToPlaybackMs ?? Infinity,
          'every signed-in call must play actual reply audio within two seconds').toBeLessThanOrEqual(2_000);
      }
      // Keep the entire played reply even when the answer misses the content
      // requirement. Both paths still have to satisfy the content assertions.
      await expect(reply).toContainText(answer);
      if (mode === 'fast' && name === 'overview') await expect(reply).toContainText(/\bproject\b/i);
      const turnModel = (name === 'coding' ? COMPLEX_MODEL : SIMPLE_MODEL).generatedBy.source;
      // The fast voice route may answer a simple turn with Mercury 3 (product routing, not the test model).
      const expectedModel = name === 'simple' && mode === 'fast'
        ? new RegExp(`Mercury 3|${turnModel}`, 'i') : new RegExp(turnModel, 'i');
      await expect(reply.getByTestId('generated-by')).toContainText(expectedModel);
      if (await hangup.isVisible()) await hangup.click();
      await page.reload();
      await waitForChatReady(page);
      await expect(reply).toHaveCount(1);
      await expect(reply).toContainText(answer);
      await info.attach('saved voice reply', { body: await page.screenshot(), contentType: 'image/png' });
      if (name === 'search' || name === 'hangup') {
        const activity = reply.getByTestId('assistant-activity-toggle').filter({ hasText: /web/i }).first();
        await expect(activity, 'the saved answer must show the Web activity').toBeVisible();
        if (await activity.getAttribute('aria-expanded') === 'false') await activity.click();
        const searches = reply.locator('[data-testid="embed-preview"][data-app-id="web"][data-skill-id="search"][data-status="finished"]');
        await expect(searches.first(), 'the saved answer must contain a finished Web search result').toBeVisible();
        const chatUrl = page.url();
        let officialSourceFound = false;
        // The URL safety filter can remove model-written links that differ from
        // source URLs. The provider result must still expose the official domain.
        for (const search of await searches.all()) {
          const overlay = await openFullscreen(page, search);
          await expect(overlay.getByTestId('search-template-grid')).toBeVisible();
          officialSourceFound = /(?:^|\b)(?:www\.)?zoo-berlin\.de\b/i.test(await overlay.innerText());
          if (officialSourceFound) {
            await info.attach('official source in saved search results', { body: await overlay.screenshot(), contentType: 'image/png' });
          }
          await closeFullscreen(page, overlay, { returnToChatUrl: chatUrl });
          if (officialSourceFound) break;
        }
        expect(officialSourceFound, 'the authenticated search must retain the official source in its result card').toBe(true);
      }
      if (name === 'coding') {
        await expect(reply.locator('[data-testid="embed-preview"][data-app-id="code"]').first(),
          'the saved complex-tier answer must own its Project edit card').toBeVisible();
        await page.goto('/projects/' + encodeURIComponent(projectId!), { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('project-workspace-header')).toBeVisible({ timeout: 25_000 });
        await page.getByTestId('project-tab-folders').click();
        const file = page.getByTestId('project-item-card').filter({ hasText: `${editName}.html` });
        await expect(file).toHaveCount(1, { timeout: 30_000 });
        await file.click();
        const source = page.getByTestId('project-embed-viewer').getByTestId('code-source-panel');
        await expect(source).toContainText(/<h1(?:\s[^>]*)?>\s*dinner\s*<\/h1>/i);
        await info.attach('saved Project source', { body: await page.screenshot(), contentType: 'image/png' });
      }
    } finally {
      const snapshot = page.isClosed() ? undefined : await probe(page).catch(() => undefined);
      const finalTurn = snapshot?.turns[0];
      if (snapshot && !finalTurn) {
        await info.attach('voice capture without a final transcript', {
          body: JSON.stringify({ samples: snapshot.input?.samples ?? 0, providers: snapshot.stt.length,
            verifiedSilence: snapshot.verifiedSilenceFrames?.length ?? 0, observationErrors: snapshot.observerErrorCount }),
          contentType: 'application/json',
        });
      }
      if (activeTurn) {
        const assistantId = monitor.turns.get(activeTurn.userId)?.assistantId;
        const identity = assistantId && { callId: activeTurn.callId, chatId: activeTurn.chatId,
          messageId: assistantId, userMessageId: activeTurn.userId };
        const phases = identity && snapshot ? voicePcmProgress(snapshot, identity) : null;
        const timing = identity && snapshot ? qualifiedVoiceTiming(snapshot, identity)?.milestones : null;
        const path = info.outputPath('voice-playback-phases.json');
        const serverMarks = await readServerMarks(page, api.origin, activeTurn.userId).catch(() => null);
        writeFileSync(path, JSON.stringify({ phases, timing, inputEndEpochMs: snapshot?.inputEndEpochMs, serverMarks,
          ...(snapshot && deliveryDiagnostics(snapshot, activeTurn.callId, activeTurn.userId)),
          capturedSources: snapshot?.output.map(({ source, currentTime, first, last, samples, ended }) => ({
            assistant: snapshot?.proseSources.some(prose => prose.source === source),
            currentTime, first, last, samples, ended,
          })),
        }));
        await info.attach('voice playback phases', { path, contentType: 'application/json' });
      }
      if (!page.isClosed() && await hangup.isVisible()) await hangup.click({ timeout: 3_000 }).catch(() => {});
      await audio.finish();
      await page.close();
    }
  });
}
