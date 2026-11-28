/** Voice turns in a chat with existing history, and the first call of a
 * just-signed-up account. External providers are deterministic CI fixtures.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { proofAudioLaunchArgs } from './helpers/proof-audio';
import { installNativeVoiceInput, nativeVoiceInput } from './helpers/voice-call-test-helpers';
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio } = require('./helpers/proof-audio');
// Proof videos carry the call's sound in sync (tests/helpers/proof-audio.ts).
const test = withProofAudio(auditedTest);
const { loginToTestAccount, sendMessage, startNewChat, waitForAssistantMessage } = require('./helpers/chat-test-helpers');
const { withMockMarker } = require('./signup-flow-helpers');
const { expireIsolatedAccessWindow } = require('./helpers/isolated-session-rotation');

test.use({
  actionTimeout: 30_000,
  launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) },
  permissions: ['microphone'],
});

test.describe('Voice mode through ordinary chat', () => {
  // Call start diagnostics: attach the controller's console lines to a failed case.
  let callConsole: string[] = [];
  test.beforeEach(async ({page}: {page: Page}) => {
    callConsole = [];
    const relevant=/\[(VoiceCall|CallPermissionPrompt|AssistantSpeech|PermissionDialog|Notifications|E2E)\]/;
    page.on('console', (message) => {
      if (message.type()!=='debug'&&(relevant.test(message.text())||message.type()==='error')) callConsole.push(`${message.type()}: ${message.text()}`.slice(0, 500));
    });
    page.on('pageerror', (error) => { callConsole.push(`pageerror: ${error.message}`.slice(0, 500)); });
  });
  test.afterEach(async ({page: _page}: {page: Page}, testInfo: import('@playwright/test').TestInfo) => {
    if (testInfo.status !== testInfo.expectedStatus && callConsole.length) {
      await testInfo.attach('voice-call-console', {body: callConsole.join('\n'), contentType: 'text/plain'});
    }
  });

  // contract-test: direct surface=gui.web assertions=video-call.audio.single-owner,video-call.chat.typed-input,video-call.chat.transcripts
  test('admits a call turn in an existing chat after the refresh cookie rotates',async({page},testInfo)=>{
    test.setTimeout(120_000);
    await installNativeVoiceInput(page);
    let acceptedCallTurns = 0;
    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== '/v1/voice-call') return;
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string' && JSON.parse(payload).type === 'text_input.accepted') acceptedCallTurns += 1;
      });
    });
    await page.addInitScript(()=>{
      const sockets:string[]=[];
      Object.assign(window,{__voiceSocketPaths:sockets});
      const NativeSocket=window.WebSocket;
      window.WebSocket=new Proxy(NativeSocket,{construct(Target,args){
        const path=new URL(String(args[0]),location.href).pathname;
        if(path==='/v1/voice-call')sockets.push(path);
        return Reflect.construct(Target,args);
      }});
    });
    await loginToTestAccount(page,()=>{},async()=>{});
    await sendMessage(page,withMockMarker('What is the capital of Germany?','chat_flow_capital','fast'),()=>{},async()=>{},'typed-exchange-before-call');
    await waitForAssistantMessage(page,{which:'last',logCheckpoint:()=>{}});
    const chatId=await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id');
    expect(chatId).toBeTruthy();
    const previousReplies = await page.getByTestId('message-assistant').count();

    // The chat socket stays open on its original credential. The newly opened
    // call uses the successor cookie, as after a session refresh in another tab.
    const refreshCookie = async () => (await page.context().cookies())
      .find(cookie => cookie.name === 'auth_refresh_token')?.value;
    const original = await refreshCookie();
    if (!original) throw new Error('Authenticated refresh cookie is missing.');
    const apiUrl = process.env.OPENMATES_E2E_API_URL;
    if (!apiUrl) throw new Error('OPENMATES_E2E_API_URL is required.');
    const sessionId = await page.evaluate(() => sessionStorage.getItem('session_id'));
    expireIsolatedAccessWindow(original);
    const rotated = await page.context().request.post(`${apiUrl}/v1/auth/session`, {
      data: { session_id: sessionId }, headers: { Origin: new URL(page.url()).origin },
    });
    expect(rotated.status()).toBe(200);
    const rotatedSession = await rotated.json();
    expect(rotatedSession.success).toBe(true);
    const successor = await refreshCookie();
    expect(Boolean(successor && successor !== original),
      'The refresh publishes a successor cookie.').toBe(true);
    // This API request bypasses the app's refresh handler. Install the
    // server-issued token as the handler would, keeping the chat socket open.
    if (typeof rotatedSession.ws_token !== 'string' || !rotatedSession.ws_token) {
      throw new Error('The refresh did not issue a signed WebSocket token.');
    }
    await page.evaluate((token: string) => sessionStorage.setItem('ws_token', token), rotatedSession.ws_token);

    await page.locator('[data-testid="voice-call-start"]:visible').click();
    await expect(page.getByTestId('voice-call-status-text')).toHaveText('Listening · You can speak now',{timeout:45_000});
    expect(await page.evaluate(()=>(window as unknown as {__voiceSocketPaths:string[]}).__voiceSocketPaths)).toHaveLength(1);
    expect(await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id')).toBe(chatId);
    await expect(page.getByTestId('notification').filter({hasText:'Voice calling is unavailable right now'})).toHaveCount(0);
    const question = 'Can you repeat the capital?';
    await page.getByTestId('message-editor').locator('[contenteditable="true"]').click();
    await page.keyboard.insertText(question);
    await page.getByTestId('composer-send-button').click();
    await expect.poll(() => acceptedCallTurns, { message: 'The voice socket must issue the typed turn.' }).toBe(1);
    await expect(page.getByTestId('message-assistant')).toHaveCount(previousReplies + 1, { timeout: 45_000 });
    await expect(page.getByTestId('message-assistant').last()).toContainText(`I received your text: ${question}`, { timeout: 30_000 });
    await page.screenshot({path:testInfo.outputPath('call-after-session-rotation.png')});
    await page.getByTestId('voice-call-hangup').click();
  });
  // contract-test: direct surface=gui.web assertions=video-call.chat.fixed-binding,video-call.audio.single-owner,video-call.lifecycle.recovery-and-billing
  test('keeps the call and its audio in the background until another chat explicitly starts one', async ({ page }) => {
    test.setTimeout(200_000);
    await installNativeVoiceInput(page);
    const outgoing: { type: string; chatId?: string; socket: number }[] = [];
    let speechCancels = 0;
    let voiceSockets = 0;
    page.on('websocket', socket => {
      const path = new URL(socket.url()).pathname;
      const index = path === '/v1/voice-call' ? ++voiceSockets : 0;
      socket.on('framesent', ({ payload }) => {
        if (typeof payload !== 'string') return;
        const frame = JSON.parse(payload);
        if (index && ['start', 'hangup'].includes(frame.type)) {
          outgoing.push({ type: frame.type, chatId: frame.chat_id, socket: index });
        }
        if (path === '/v1/ws' && frame.type === 'assistant_speech' && frame.payload?.action === 'cancel') {
          speechCancels++;
        }
      });
    });
    await loginToTestAccount(page, () => {}, async () => {});
    const openedChat = page.getByTestId('active-chat-container');
    const createChat = async (prompt: string) => {
      await sendMessage(page, withMockMarker(prompt, 'chat_flow_capital', 'fast'));
      await waitForAssistantMessage(page, { which: 'last', logCheckpoint: () => {} });
      await expect(openedChat).toHaveAttribute('data-current-chat-id', /^[a-f0-9-]{36}$/i);
      return (await openedChat.getAttribute('data-current-chat-id'))!;
    };
    const otherChat = await createChat('What is the capital of Germany?');
    await startNewChat(page);
    const callChat = await createChat('What is the capital of France?');
    expect(callChat).not.toBe(otherChat);

    const handset = page.locator('[data-testid="voice-call-start"]:visible');
    const close = page.locator('[data-testid="chat-close-button"]:visible,[data-testid="voice-call-close-chat"]:visible');
    const listening = page.getByTestId('voice-call-status-text');
    await handset.click();
    await expect(listening).toContainText('Listening', { timeout: 45_000 });

    try {
      const editor = page.getByTestId('message-editor').locator('[contenteditable="true"]');
      await editor.click();
      await page.keyboard.insertText('Can you repeat the capital?');
      await page.getByTestId('composer-send-button').click();
      // Wait until this call owns an assistant reply. Before the fix, closing
      // the pane then sends a cancel for that reply even though the call stays live.
      await expect(page.getByTestId('message-assistant').last()).toContainText('I received your text:', { timeout: 40_000 });
      const beforeClose = speechCancels;
      await close.click();
      await expect(page.getByTestId('voice-call-pill')).toBeVisible();
      const samples = (await nativeVoiceInput(page)).samples;
      await expect.poll(async () => (await nativeVoiceInput(page)).samples).toBeGreaterThan(samples);

      await page.evaluate(chatId => { window.location.hash = 'chat-id=' + chatId; }, otherChat);
      await expect(openedChat).toHaveAttribute('data-current-chat-id', otherChat);
      await expect(page.getByTestId('voice-call-pill')).toBeVisible();
      expect(speechCancels).toBe(beforeClose);
      expect(outgoing).toEqual([{ type: 'start', chatId: callChat, socket: 1 }]);
      expect((await nativeVoiceInput(page)).captureRequests).toBe(1);

      await expect(handset).toHaveAccessibleName(/start/i);
      await handset.click();
      await expect(listening).toContainText('Listening', { timeout: 45_000 });
      await expect.poll(() => outgoing.map(frame => [frame.type, frame.socket]))
        .toEqual([['start', 1], ['hangup', 1], ['start', 2]]);
      expect(outgoing[2].chatId).toBe(otherChat);
      await expect(page.getByTestId('voice-call-pill')).toHaveCount(0);
    } finally {
      const hangup = page.getByTestId('voice-call-hangup');
      if (await hangup.isVisible()) await hangup.click();
    }
  });

  // contract-test: direct surface=gui.web assertions=video-call.chat.fixed-binding,video-call.chat.transcripts,video-call.audio.single-owner
  test('delivers a turn spoken while another chat is open to the call chat, speaks the reply and keeps the call live', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await installNativeVoiceInput(page);
    // Count real reply playback (not the silent autoplay grant) while the call chat is hidden.
    await page.addInitScript(() => {
      const plays: string[] = [];
      Object.assign(window, { __replyPlays: plays });
      const nativePlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function(...args: Parameters<HTMLMediaElement['play']>) {
        if (this instanceof HTMLAudioElement && this.src && !this.src.startsWith('data:')) plays.push(location.hash);
        return nativePlay.apply(this, args);
      };
    });
    const voiceStarts: (string | undefined)[] = [];
    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== '/v1/voice-call') return;
      socket.on('framesent', ({ payload }) => {
        if (typeof payload !== 'string') return;
        const frame = JSON.parse(payload);
        if (frame.type === 'start') voiceStarts.push(frame.chat_id);
      });
    });
    // Chat-load and voice-delivery console lines, attached for diagnosis.
    const loadLog: string[] = [];
    page.on('console', message => {
      const text = message.text();
      if (/ActiveChat|rustCore|RustHistory|history|voiceCall|voice turn|chatSync/i.test(text)) loadLog.push(`[${message.type()}] ${text}`.slice(0, 600));
    });
    await loginToTestAccount(page, () => {}, async () => {});
    const openedChat = page.getByTestId('active-chat-container');
    const createChat = async (prompt: string) => {
      await sendMessage(page, withMockMarker(prompt, 'chat_flow_capital', 'fast'));
      await waitForAssistantMessage(page, { which: 'last', logCheckpoint: () => {} });
      await expect(openedChat).toHaveAttribute('data-current-chat-id', /^[a-f0-9-]{36}$/i);
      return (await openedChat.getAttribute('data-current-chat-id'))!;
    };
    const otherChat = await createChat('What is the capital of Germany?');
    await startNewChat(page);
    const callChat = await createChat('What is the capital of France?');
    const callReplies = await page.getByTestId('message-assistant').count();

    await page.locator('[data-testid="voice-call-start"]:visible').click();
    const status = page.getByTestId('voice-call-status-text');
    await expect(status).toContainText('Listening', { timeout: 45_000 });
    try {
      // Read another chat, as the user did, then speak.
      await page.evaluate(chatId => { window.location.hash = 'chat-id=' + chatId; }, otherChat);
      await expect(openedChat).toHaveAttribute('data-current-chat-id', otherChat);
      await expect(page.getByTestId('voice-call-pill')).toBeVisible();
      // The other chat holds exactly its one capital answer; wait until it has rendered before counting.
      await expect(page.getByTestId('message-assistant')).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByTestId('message-assistant').first()).toContainText('Berlin');
      const otherReplies = 1;
      const playsBefore = await page.evaluate(() => (window as unknown as { __replyPlays: string[] }).__replyPlays.length);
      await expect.poll(async () => (await nativeVoiceInput(page)).speechReady).toBe(true);
      await page.evaluate(() => (window as unknown as { __nativeVoiceInput: { play: (short: boolean) => void } }).__nativeVoiceInput.play(false));

      // The reply is spoken while the other chat stays open, and nothing lands there.
      await expect.poll(() => page.evaluate(() => (window as unknown as { __replyPlays: string[] }).__replyPlays.length),
        { timeout: 90_000, message: 'The reply to a turn spoken in the background must be played' }).toBeGreaterThan(playsBefore);
      await expect(openedChat).toHaveAttribute('data-current-chat-id', otherChat);
      await expect(page.getByTestId('message-user').filter({ hasText: 'ramen' })).toHaveCount(0);
      expect(await page.getByTestId('message-assistant').count()).toBe(otherReplies);
      await expect(page.getByTestId('voice-call-pill')).toBeVisible();
      await expect(page.getByTestId('notification').filter({ hasText: /could not be sent|call was stopped/i })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('background-turn-other-chat.png') });

      // Back in the call chat: the turn and its answer are there, the turn is sent, the call is still live.
      await page.getByTestId('voice-call-pill').click();
      await expect(openedChat).toHaveAttribute('data-current-chat-id', callChat);
      loadLog.push('[test] reopened call chat');
      await expect(page.getByTestId('message-assistant')).toHaveCount(callReplies + 1, { timeout: 30_000 });
      // Message text renders only once a row enters the viewport (ReadOnlyMessage
      // lazy editor), so look at the newest rows the way the user would.
      await page.getByTestId('message-assistant').last().scrollIntoViewIfNeeded();
      await expect(page.getByTestId('message-user').filter({ hasText: 'ramen' })).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByTestId('message-assistant').last()).toContainText('ramen');
      await expect(page.getByText('Sending…')).toHaveCount(0);
      await expect(page.getByTestId('voice-call-ended')).toHaveCount(0);
      // Live call: listening, speaking, or input paused after the test voice's silence (resumes on speech).
      await expect(status).toContainText(/Listening|Speaking|Speak to resume call\./);
      expect(voiceStarts).toEqual([callChat]);
      await page.screenshot({ path: testInfo.outputPath('background-turn-call-chat.png') });
    } finally {
      await testInfo.attach('chat-load-log', { body: loadLog.join('\n'), contentType: 'text/plain' });
      const hangup = page.getByTestId('voice-call-hangup');
      if (await hangup.isVisible()) await hangup.click();
    }
  });

  // Slow replayed answer with a web and an image search: the search finishes at
  // 60% of the stream, so the call can end or start while the skill still runs.
  const SLOW_SKILL_PROMPT = "Search on the web for 'Berlin weather'";
  const SLOW_SKILL_START = 'Based on the current date';
  const SLOW_SKILL_ENDING = 'plan specific activities';
  // The answer has started streaming and its searches still run (they finish at 60%).
  const expectAnswerMidSkill = async (page: Page) => {
    const reply = page.getByTestId('message-assistant').last();
    await expect(reply).toContainText(SLOW_SKILL_START, { timeout: 60_000 });
    await expect(reply).not.toContainText(SLOW_SKILL_ENDING);
  };
  const expectCompleteSkillAnswer = async (page: Page) => {
    const reply = page.getByTestId('message-assistant').last();
    await reply.scrollIntoViewIfNeeded();
    await expect(reply).toContainText(SLOW_SKILL_ENDING, { timeout: 90_000 });
    // Search results sit in the folded "Used the … apps" row of the answer.
    const activity = reply.getByTestId('assistant-activity-toggle');
    await expect(activity).toBeVisible({ timeout: 10_000 });
    if ((await activity.getAttribute('aria-expanded')) !== 'true') await activity.click();
    await expect(page.locator('[data-testid="embed-preview"][data-app-id="web"][data-skill-id="search"][data-status="finished"]').first())
      .toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="embed-preview"][data-status="processing"]')).toHaveCount(0, { timeout: 30_000 });
  };

  // contract-test: direct surface=gui.web assertions=video-call.chat.fixed-binding,video-call.chat.skill-integration
  test('ending the call mid-answer and mid-skill keeps the full text reply and the skill results', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await installNativeVoiceInput(page);
    await loginToTestAccount(page, () => {}, async () => {});
    await sendMessage(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital', 'fast'));
    await waitForAssistantMessage(page, { which: 'last', logCheckpoint: () => {} });
    const replies = await page.getByTestId('message-assistant').count();

    await page.locator('[data-testid="voice-call-start"]:visible').click();
    await expect(page.getByTestId('voice-call-status-text')).toContainText('Listening', { timeout: 45_000 });
    // A typed turn of the call: it is answered in voice mode until the call ends.
    await page.getByTestId('message-editor').locator('[contenteditable="true"]').click();
    await page.keyboard.insertText(withMockMarker(SLOW_SKILL_PROMPT, 'voice_call_skill_hangup'));
    await page.getByTestId('composer-send-button').click();
    await expect(page.getByTestId('message-assistant')).toHaveCount(replies + 1, { timeout: 45_000 });
    // Hang up while the search still runs and the answer is still streaming.
    await expectAnswerMidSkill(page);
    await page.screenshot({ path: testInfo.outputPath('hangup-mid-skill-before.png') });
    await page.getByTestId('voice-call-hangup').click();
    await expect(page.getByTestId('voice-call-hangup')).toHaveCount(0, { timeout: 15_000 });

    // Only the audio stopped: the answer and its search results still arrive as text.
    await expectCompleteSkillAnswer(page);
    await expect(page.getByTestId('message-assistant')).toHaveCount(replies + 1);
    await page.screenshot({ path: testInfo.outputPath('hangup-mid-skill-after.png') });
  });

  // contract-test: direct surface=gui.web assertions=video-call.chat.fixed-binding,video-call.chat.skill-integration
  test('starting a call mid-answer and mid-skill keeps the full text reply and the skill results', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await installNativeVoiceInput(page);
    await loginToTestAccount(page, () => {}, async () => {});
    await sendMessage(page, withMockMarker(SLOW_SKILL_PROMPT, 'voice_call_skill_hangup'));
    await expectAnswerMidSkill(page);

    await page.locator('[data-testid="voice-call-start"]:visible').click();
    const status = page.getByTestId('voice-call-status-text');
    await expect(status).toContainText(/Listening|Speaking|Thinking/, { timeout: 45_000 });
    await page.screenshot({ path: testInfo.outputPath('call-started-mid-answer.png') });

    await expectCompleteSkillAnswer(page);
    await expect(page.getByTestId('message-assistant')).toHaveCount(1);
    await expect(page.getByTestId('voice-call-ended')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('call-started-mid-answer-after.png') });
    await page.getByTestId('voice-call-hangup').click();
  });

});

test.describe('First voice call of a just-signed-up account', () => {
  const {
    buildSignupEmail, cleanupFailedSignupAccount, configureCloudSignupUiForCi, createSignupEmailClient,
    checkSignupEmailQuota, getE2EDebugUrl, getSignupTestDomain, setToggleChecked, validateSignupInviteIfRequired,
  } = require('./signup-flow-helpers');
  const { openSignupInterface } = require('./helpers/chat-test-helpers');

  // contract-test: direct surface=gui.web assertions=video-call.audio.single-owner
  test('starts the first voice call right after password signup without reload', async ({ page, context }, testInfo) => {
    test.setTimeout(480_000);
    const signupDomain = getSignupTestDomain(process.env.SIGNUP_TEST_EMAIL_DOMAINS);
    test.skip(!signupDomain, 'SIGNUP_TEST_EMAIL_DOMAINS must include a test domain.');
    const emailClient = createSignupEmailClient();
    test.skip(!emailClient, 'A signup test inbox is required.');
    const giftedInvite = process.env.E2E_SIGNUP_GIFTED_INVITE_CODE;
    test.skip(!giftedInvite, 'E2E_SIGNUP_GIFTED_INVITE_CODE is seeded by the isolated CI runner.');
    const quota = await checkSignupEmailQuota();
    test.skip(!quota.available, `Email quota reached (${quota.current}/${quota.limit}).`);
    const { waitForMessage, extractSixDigitCode } = emailClient;

    await installNativeVoiceInput(page);
    // Call and core warnings name the refusal reason when the call does not connect.
    const callConsole: string[] = [];
    page.on('console', (message) => {
      const line = message.text();
      if (/\[(VoiceCall|RustCore)\]/.test(line) && callConsole.length < 200) callConsole.push(`${Math.round(performance.now())} ${message.type()}: ${line.slice(0, 300)}`);
    });
    await page.addInitScript(() => {
      const sockets: string[] = [];
      Object.assign(window, { __voiceSocketPaths: sockets });
      const NativeSocket = window.WebSocket;
      window.WebSocket = new Proxy(NativeSocket, { construct(Target, args) {
        const path = new URL(String(args[0]), location.href).pathname;
        if (path === '/v1/voice-call') sockets.push(path);
        return Reflect.construct(Target, args);
      } });
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    const signupEmail = buildSignupEmail(signupDomain);
    const emailLocal = signupEmail.split('@')[0];
    const signupUsername = emailLocal.includes('+') ? emailLocal.split('+')[1] : emailLocal;
    const signupPassword = `Aa1!${randomUUID()}`;
    // This signup uses the single-use invite that carries gifted credits.
    const sharedInvite = process.env.E2E_SIGNUP_INVITE_CODE;
    process.env.E2E_SIGNUP_INVITE_CODE = giftedInvite;
    try {
      await configureCloudSignupUiForCi(page);
      // The invite carries gifted credits, so the new account can pay for the
      // call and the call itself must connect (TASK-950).
      await page.goto(getE2EDebugUrl('/'));
      await openSignupInterface(page);
      const loginTabs = page.getByTestId('login-tabs');
      await expect(loginTabs).toBeVisible();
      await loginTabs.getByRole('button', { name: /sign up/i }).click();
      // Isolated CI signup requires an invite. The shared helper skips the
      // step when the field is not rendered yet, so wait for it first.
      await expect(page.getByTestId('signup-invite-code-input')).toBeVisible({ timeout: 15_000 });
      await validateSignupInviteIfRequired(page, () => undefined);
      await page.locator('input[type="email"][autocomplete="email"]').fill(signupEmail);
      await page.locator('input[autocomplete="username"]').fill(signupUsername);
      await setToggleChecked(page.locator('#terms-agreed-toggle'), true);
      await setToggleChecked(page.locator('#privacy-agreed-toggle'), true);
      const emailRequestedAt = new Date().toISOString();
      await page.getByRole('button', { name: /create new account/i }).click();
      await expect(page.getByRole('link', { name: /open mail app/i })).toBeVisible({ timeout: 10_000 });
      const message = await waitForMessage({ sentTo: signupEmail, receivedAfter: emailRequestedAt });
      const emailCode = extractSixDigitCode(message);
      expect(emailCode, 'Expected a 6-digit email confirmation code.').toBeTruthy();
      await page.locator('input[inputmode="numeric"][maxlength="6"]').fill(emailCode);
      await expect(page.locator('#signup-password-option')).toBeVisible({ timeout: 10_000 });
      await page.locator('#signup-password-option').click();
      const passwordInputs = page.locator('input[autocomplete="new-password"]');
      await expect(passwordInputs).toHaveCount(2);
      await passwordInputs.nth(0).fill(signupPassword);
      await passwordInputs.nth(1).fill(signupPassword);
      await page.locator('#signup-password-continue').click();
      // No reload from here on: the signup profile still has user_id null.
      await expect(page.getByTestId('message-editor')).toBeVisible({ timeout: 30_000 });
      // Accept the invite's gift as the web gift button does (same endpoint, the
      // session's own cookies); the page is not reloaded.
      const gift = await page.evaluate(async (apiUrl: string) => {
        const response = await fetch(`${apiUrl}/v1/auth/accept-gift`, {
          method: 'POST', credentials: 'include', headers: { Accept: 'application/json' },
        });
        const body = await response.json().catch(() => ({}));
        return { status: response.status, success: body.success === true, credits: body.current_credits };
      }, process.env.PLAYWRIGHT_TEST_API_URL!);
      expect(gift, 'the invite gift must be accepted before the call').toMatchObject({ status: 200, success: true });

      // TASK-6308: the call starts in the SAME chat that already holds a typed
      // exchange, as the stalled dev report did (no /v1/voice-call socket).
      await sendMessage(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital', 'fast'), () => {}, async () => {}, 'signup-typed-exchange');
      await waitForAssistantMessage(page, { which: 'last', logCheckpoint: () => {} });
      const typedChatId = await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id');
      expect(typedChatId, 'the typed exchange must have created a chat').toBeTruthy();

      await page.evaluate(() => {
        const seen: string[] = [];
        Object.assign(window, { __voiceUnavailableSeen: seen });
        setInterval(() => {
          for (const node of document.querySelectorAll('[data-testid="notification"]')) {
            if (node.textContent?.includes('Voice calling is unavailable right now')) seen.push(node.textContent);
          }
        }, 50);
      });
      // Isolated CI acknowledges voice processing by fixture, so no privacy
      // notice appears here; the notice itself is covered by its own case.
      await page.locator('[data-testid="voice-call-start"]:visible').click();
      await expect(page.getByTestId('voice-call-status-text')).toHaveText('Listening · You can speak now', { timeout: 45_000 });
      await page.screenshot({ path: testInfo.outputPath('first-call-after-signup-listening.png') });

      expect(await page.evaluate(() => (window as unknown as { __voiceUnavailableSeen: string[] }).__voiceUnavailableSeen)).toEqual([]);
      await expect(page.getByTestId('notification').filter({ hasText: 'Voice calling is unavailable right now' })).toHaveCount(0);
      expect(await page.evaluate(() => (window as unknown as { __voiceSocketPaths: string[] }).__voiceSocketPaths)).toHaveLength(1);
      expect(await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id'), 'the call stays in the typed chat').toBe(typedChatId);
      // The core admission runs while the call connects (only turns wait for
      // it), so read its final outcome, not the stage shown at Listening. A
      // refused admission ends the call, which the checks below also catch.
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.rustCoreAdmit), {
        timeout: 45_000, message: 'the call chat must be admitted into the core',
      }).toBe('ok');
      // A connected call can become automatically idle while core admission settles.
      await expect(page.getByTestId('voice-call-status-text')).toHaveText(/^(Listening · You can speak now|Speak to resume call\.)$/);
      await expect(page.getByTestId('notification').filter({ hasText: 'Voice calling is unavailable right now' })).toHaveCount(0);
      await page.getByTestId('voice-call-hangup').click();
    } finally {
      const stages = await page.evaluate(() => performance.getEntriesByType('mark')
        .filter(mark => mark.name.startsWith('openmates:rust:'))
        .map(mark => `${Math.round(mark.startTime)} ${mark.name.slice(15)}`)).catch(() => [] as string[]);
      await testInfo.attach('first-call-console.txt', { body: [...callConsole, '--- core stages', ...stages].join('\n'), contentType: 'text/plain' });
      process.env.E2E_SIGNUP_INVITE_CODE = sharedInvite;
      await cleanupFailedSignupAccount(signupEmail, console.log, { testFile: testInfo.file || 'voice-call-existing-chat.spec.ts' });
    }
  });
});
