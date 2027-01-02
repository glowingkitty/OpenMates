/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Regression: a follow-up sent right after a reload (Stay logged in) must send and
 * get a reply. Send on the timeline, open the chat and wait for the reply, reload
 * the open chat, then type and click Send as soon as the reply stands there again.
 * The first account sync after a reload makes the app read the privacy settings again. The
 * first test lets this happen when the question already stands in the chat and is about to be
 * handed over: the moment in which it was taken back and its words stayed in the field.
 */
export {};
const { test, expect } = require('./helpers/cookie-audit');
const { createSignupLogger, createStepScreenshotter, archiveExistingScreenshots,
  getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('./signup-flow-helpers');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { expireIsolatedAccessWindow } = require('./helpers/isolated-session-rotation');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

/** Types into the field of the timeline or of the open chat and sends at once. */
async function typeAndSend(page: any, text: string): Promise<void> {
  const field = page.getByTestId('tl-field');
  if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60000 });
  await expect(field).toBeFocused();
  await page.keyboard.insertText(text);
  await page.getByTestId('tl-send').click();
}

/**
 * Once armed, the next send meets a reread of the settings right before the question is handed over.
 * The event is the one the app gives when the server says that the account's settings are synced.
 */
async function rereadSettingsDuringSend(page: any) {
  await page.addInitScript(() => {
    const steps: { phase: string }[] = [];
    const own = window as any;
    sessionStorage.setItem('openmates:send-prep-timing', '1');
    own.__settingsReread = { armed: false, times: 0 };
    steps.push = (...added) => {
      if (own.__settingsReread.armed && added.some(step => step.phase === 'send_new_message_begin')) {
        own.__settingsReread = { armed: false, times: own.__settingsReread.times + 1 };
        window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady', { detail: {} }));
      }
      return Array.prototype.push.apply(steps, added);
    };
    own.__openmatesSendPrepPhases = steps;
  });
  return {
    arm: () => page.evaluate(() => { (window as any).__settingsReread.armed = true; }),
    times: () => page.evaluate(() => (window as any).__settingsReread.times),
  };
}

async function expectTurns(page: any, turns: number): Promise<void> {
  await expect(page.getByTestId('tl-msg-user')).toHaveCount(turns, { timeout: 30000 });
  await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(turns, { timeout: 90000 });
  await expect(page.getByTestId('tl-msg-assistant').last()).not.toBeEmpty();
}

/** A new chat with one answered question, opened at its own address. */
async function openAnsweredChat(page: any): Promise<void> {
  await installE2EServerContentOverrideGate(page, 'chat-reload-followup-send');
  await page.goto('/?day=day');
  await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60000 });
  await typeAndSend(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital', 'fast'));
  const card = page.locator('[data-testid="tl-card"][data-hero="true"]').filter({ hasText: 'capital of Germany' });
  await expect(card).toHaveAttribute('data-state', 'done', { timeout: 90000 });
  await page.goto(`/?card=${await card.getAttribute('data-card-id')}&mode=chat`);
  await expectTurns(page, 1);
}

// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
test('follow-up sent right after a reload is not stuck as a queued edit and gets a reply', async ({ page }: { page: any }, testInfo: any) => {
  test.setTimeout(240000);
  test.skip(!TEST_EMAIL || !TEST_PASSWORD || !TEST_OTP_KEY, 'Test account credentials are required.');
  const logs: string[] = [];
  page.on('console', (msg: any) => {
    const text = msg.text();
    if (/^(error|warning)$/.test(msg.type()) || /handleSend/.test(text)) logs.push(`${msg.type()} ${text.slice(0, 400)}`);
  });
  const logCheckpoint = createSignupLogger('RELOAD_FOLLOWUP_SEND');
  const takeStepScreenshot = createStepScreenshotter(logCheckpoint);
  try {
    await archiveExistingScreenshots(logCheckpoint);
    const reread = await rereadSettingsDuringSend(page);
    await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
    await openAnsweredChat(page);
    await page.waitForTimeout(4000); // playwright-determinism: allow (lets the server store the reply before the reload)

    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 30000 });
    await expect(page.getByTestId('tl-msg-user')).toHaveCount(1);

    await reread.arm();
    await typeAndSend(page, withMockMarker('Help me plan an open source conference.', 'chat_recommendations', 'medium'));
    await expect.poll(() => reread.times(), { timeout: 30000, message: 'the settings were read again during the send' }).toBe(1);
    await expectTurns(page, 2);
    await expect(page.getByTestId('tl-field'), 'the words have gone out').toHaveCount(0);
    await expect(page.getByTestId('tl-msg-refused')).toHaveCount(0);
  } finally {
    await testInfo.attach('console-sync-logs', { body: logs.slice(-200).join('\n'), contentType: 'text/plain' });
    await testInfo.attach('final-state', { body: await page.screenshot().catch(() => Buffer.from('')), contentType: 'image/png' });
  }
});

async function sendRightAway(page: any, text: string, expectedTurns: number): Promise<void> {
  await typeAndSend(page, text);
  await expectTurns(page, expectedTurns);
}

// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission,auth.session.lifecycle
test('first send after several reloads and a refresh-token rotation is accepted on the open socket', async ({ page }: { page: any }, testInfo: any) => {
  test.setTimeout(300000);
  test.skip(!TEST_EMAIL || !TEST_PASSWORD || !TEST_OTP_KEY, 'Test account credentials are required.');
  test.skip(process.env.OPENMATES_CI_ISOLATED !== '1', 'Rotating the session requires the disposable isolated CI backend.');
  const logs: string[] = [];
  page.on('console', (msg: any) => {
    const text = msg.text();
    if (/^(error|warning)$/.test(msg.type()) || /handleSend|PreparedPrivacy/.test(text)) logs.push(`${msg.type()} ${text.slice(0, 400)}`);
  });
  const refusals = () => logs.filter(line => /Freshness check refused|Reason: Session (unavailable|invalid)|^error Failed to handle message send:/.test(line));
  const logCheckpoint = createSignupLogger('RELOAD_ROTATION_SEND');
  const takeStepScreenshot = createStepScreenshotter(logCheckpoint);
  try {
    await archiveExistingScreenshots(logCheckpoint);
    await loginToTestAccount(page, logCheckpoint, takeStepScreenshot);
    await openAnsweredChat(page);
    await page.waitForTimeout(4000); // playwright-determinism: allow (lets the server store the reply before the reload)

    for (let reload = 0; reload < 3; reload += 1) {
      // The page's own /session call writes back the expiry it read when it began, so one
      // that is still running would undo the expired access window set below.
      const ownSessionCall = page.waitForResponse((response: any) =>
        new URL(response.url()).pathname === '/v1/auth/session' && response.request().method() === 'POST', { timeout: 30000 });
      await page.reload({ waitUntil: 'commit' });
      await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 30000 });
      await ownSessionCall;
    }

    // Rotate the refresh token while this page's socket stays open on the old
    // hash, exactly as another tab's reload or a near-expiry /session does.
    const cookie = async () => (await page.context().cookies()).find((value: any) => value.name === 'auth_refresh_token')?.value;
    const original = await cookie();
    if (!original) throw new Error('Authenticated refresh cookie is missing.');
    const apiUrl = process.env.OPENMATES_E2E_API_URL;
    if (!apiUrl) throw new Error('OPENMATES_E2E_API_URL is required.');
    const sessionId = await page.evaluate(() => sessionStorage.getItem('session_id'));
    expireIsolatedAccessWindow(original);
    const rotated = await page.context().request.post(`${apiUrl}/v1/auth/session`, {
      data: { session_id: sessionId }, headers: { Origin: new URL(page.url()).origin },
    });
    expect(rotated.status()).toBe(200);
    expect((await rotated.json()).success).toBe(true);
    expect(await cookie(), 'The /session call must publish a successor cookie.').not.toBe(original);

    await sendRightAway(page, withMockMarker('Help me plan an open source conference.', 'chat_recommendations', 'medium'), 2);
    expect(refusals(), 'The send-time privacy check must accept the rotated session.').toEqual([]);

    // One full session-watcher interval: the rotated socket must not be closed.
    await page.waitForTimeout(12000); // playwright-determinism: allow (one full interval of the session watcher is what is tested)
    expect(refusals(), 'The open socket must survive refresh-token rotation.').toEqual([]);

    // A further reload followed by an immediate send uses the successor cookie.
    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(2, { timeout: 30000 });
    await sendRightAway(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital', 'fast'), 3);
    expect(refusals()).toEqual([]);
  } finally {
    await testInfo.attach('console-sync-logs', { body: logs.slice(-200).join('\n'), contentType: 'text/plain' });
    await testInfo.attach('final-state', { body: await page.screenshot().catch(() => Buffer.from('')), contentType: 'image/png' });
  }
});
