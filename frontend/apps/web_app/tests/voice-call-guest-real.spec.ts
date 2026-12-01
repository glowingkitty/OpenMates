/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=visual_smoke_not_needed (dev-host check; the audio proof video of the call is attached)
/**
 * Real guest voice call on a deployed host, no mocks (not part of isolated CI).
 * Runs only when VOICE_GUEST_REAL_BASE_URL names the host. A fresh browser context
 * without cookies presses Start, accepts the privacy notice, the fake microphone plays
 * the same generated question as the signed-in check. The test verifies the heard text, an
 * assistant reply, a 200 from /v1/anonymous/speech and audio playback, then hangs up.
 * VOICE_CHECK_RECEIPT (a file path) receives a JSON receipt on success and failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';

const { expect, test: playwrightTest } = require('@playwright/test');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');

const BASE_URL = process.env.VOICE_GUEST_REAL_BASE_URL || '';
const RECEIPT = process.env.VOICE_CHECK_RECEIPT || '';
const SPEECH_DIR = process.env.VOICE_CALL_REAL_SPEECH_DIR;
const SCENARIO = process.env.VOICE_CALL_REAL_SCENARIO || 'capital';
const voiceWav = SPEECH_DIR ? path.join(SPEECH_DIR, `${SCENARIO}.wav`) : null;
// VOICE_GUEST_REAL_PHONE=1 runs the same call in a touch phone viewport (mobile layout).
const PHONE = process.env.VOICE_GUEST_REAL_PHONE === '1';
// VOICE_GUEST_REAL_AFTER_LOGOUT=1 signs the test account in and out in the same tab first
// (the call then starts in a tab that was signed in a moment ago, as after a real logout).
const AFTER_LOGOUT = process.env.VOICE_GUEST_REAL_AFTER_LOGOUT === '1';
// VOICE_GUEST_REAL_STALE_COOKIE=1 is a returning visitor: the browser still holds an old
// login cookie whose session no longer exists anywhere (issue 9PTE6, 1 Dec: the server
// refused such a call with 403 and the call bar vanished right after it appeared).
const STALE_COOKIE = process.env.VOICE_GUEST_REAL_STALE_COOKIE === '1';
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const test = withProofAudio(playwrightTest);
test.use({
  baseURL: BASE_URL || undefined,
  viewport: PHONE ? { width: 390, height: 844 } : { width: 1280, height: 720 },
  ...(PHONE ? { hasTouch: true, isMobile: true } : {}),
  permissions: ['microphone'],
  launchOptions: { args: proofAudioLaunchArgs({ voiceWav }) },
});

interface Receipt { status: 'passed' | 'failed'; heard_text: string; reply_text: string; speech_status: number | null; error: string }

function writeReceipt(receipt: Receipt): void {
  if (!RECEIPT) return;
  fs.mkdirSync(path.dirname(path.resolve(RECEIPT)), { recursive: true });
  fs.writeFileSync(RECEIPT, JSON.stringify({ ...receipt, base_url: BASE_URL, finished_at: new Date().toISOString() }, null, 2));
}

test.describe('guest voice call on a real host', () => {
  test.skip(!BASE_URL, 'set VOICE_GUEST_REAL_BASE_URL to run the real guest voice call check');

  // contract-test: direct surface=gui.web assertions=video-call.guest-calls
  test('a signed-out visitor speaks and hears the answer', async ({ page }: { page: Page }, testInfo: TestInfo) => {
    const testStartedAt = Date.now();
    test.setTimeout(180_000);
    const receipt: Receipt = { status: 'failed', heard_text: '', reply_text: '', speech_status: null, error: '' };
    const consoleLines: string[] = [];
    try {
      expect(voiceWav && fs.existsSync(voiceWav), 'generated microphone question').toBe(true);
      if (!AFTER_LOGOUT) expect(await page.context().cookies(), 'fresh context has no cookies').toEqual([]);
      if (STALE_COOKIE) {
        const apiOrigin = new URL(BASE_URL).origin.replace('://app.', '://api.');
        const stale = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
        await page.context().addCookies([{ name: 'auth_refresh_token', value: stale, url: apiOrigin, secure: true, httpOnly: true, sameSite: 'Lax' }]);
      }
      await page.addInitScript(() => {
        const proof = Object.assign(window, { __guestVoiceAudioFinished: 0 });
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
          const result = play.call(this);
          if (this instanceof HTMLAudioElement && this.src.startsWith('blob:')) {
            this.addEventListener('ended', () => { proof.__guestVoiceAudioFinished += 1; }, { once: true });
          }
          return result;
        };
      });
      page.on('console', message => {
        const text = message.text();
        if (message.type() === 'error' || message.type() === 'warning' || /voice|guest|anonymous/i.test(text)) {
          consoleLines.push(`[${message.type()}] ${text}`.slice(0, 400));
        }
      });
      page.on('response', response => {
        if (new URL(response.url()).pathname === '/v1/anonymous/speech') receipt.speech_status = response.status();
      });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      if (AFTER_LOGOUT) {
        await loginToTestAccount(page);
        const settings = page.locator('[data-testid="settings-menu"].visible');
        if (!(await settings.isVisible().catch(() => false))) await page.getByTestId('profile-container').click();
        await expect(settings).toBeVisible({ timeout: 10_000 });
        await page.getByRole('menuitem', { name: /logout|abmelden/i }).click();
        await expect(page.locator('[data-authenticated="true"]')).toHaveCount(0, { timeout: 15_000 });
        await testInfo.attach('signed-out-again', { body: await page.screenshot(), contentType: 'image/png' });
      }
      const start = page.locator('[data-testid="voice-call-start"]:visible');
      await expect(start).toBeVisible({ timeout: 30_000 });
      // Bound the recurring smoke call even if speech stalls.
      testInfo.setTimeout(Date.now() - testStartedAt + 45_000);
      await start.click();
      const notice = page.getByTestId('notification').filter({ hasText: 'Continue' });
      await expect(notice).toBeVisible({ timeout: 10_000 });
      await notice.getByTestId('notification-action').click();
      await expect(page.getByTestId('voice-call-bar')).toBeVisible({ timeout: 30_000 });
      const user = page.getByTestId('message-user').first();
      await expect(user).toBeVisible({ timeout: 90_000 });
      receipt.heard_text = ((await user.innerText()) || '').trim();
      expect(receipt.heard_text, 'the spoken question was transcribed').toMatch(/capital of France/i);
      const assistant = page.getByTestId('message-assistant').first();
      await expect(assistant).toContainText(/Paris/i, { timeout: 120_000 });
      receipt.reply_text = ((await assistant.innerText()) || '').trim();
      await expect.poll(() => receipt.speech_status, { timeout: 30_000 }).toBe(200);
      await expect.poll(() => page.evaluate(() =>
        (window as unknown as { __guestVoiceAudioFinished: number }).__guestVoiceAudioFinished), { timeout: 30_000 }).toBeGreaterThan(0);
      await testInfo.attach('guest-call-answered', { body: await page.screenshot(), contentType: 'image/png' });
      await page.getByTestId('voice-call-hangup').click();
      await expect(page.getByTestId('voice-call-bar')).toHaveCount(0, { timeout: 10_000 });
      receipt.status = 'passed';
    } catch (error) {
      receipt.error = error instanceof Error ? error.message.slice(0, 1000) : String(error);
      throw error;
    } finally {
      await testInfo.attach('console', { body: consoleLines.join('\n'), contentType: 'text/plain' });
      writeReceipt(receipt);
    }
  });
});
