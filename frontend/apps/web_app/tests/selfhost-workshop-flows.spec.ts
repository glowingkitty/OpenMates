/* eslint-disable @typescript-eslint/no-require-imports */
import type { Browser, BrowserContext, Page, Response } from '@playwright/test';

export {};

/**
 * Self-hosted workshop flows.
 *
 * Everyday browser flows of the self-hosting edition, run against the real
 * installed stack of the selfhost-image CI target: Project quick-create at /new,
 * web search without a search key, a file upload in a chat, a persisted setting
 * and chat data surviving `openmates server restart`.
 *
 * Chat flows that need a model answer register only with SELFHOST_LIVE_AI=1
 * (a throwaway install with an OpenRouter key); the keyless CI install runs the
 * other three flows and stays free of skipped tests.
 */

const { test, expect } = require('@playwright/test');
const path = require('node:path');
const fs = require('node:fs');
const { startNewChat, sendMessage, waitForAssistantMessage, loginToTestAccount } = require('./helpers/chat-test-helpers');
const { createProject, submitQuickCreate } = require('./helpers/project-quick-create');
const { naturalProjectName } = require('./helpers/project-names');
const { enableLiveFlag } = require('./helpers/live-collab');
const {
 SELFHOST_API_URL, SELFHOST_INSTALL_PATH, runOpenMatesServer, recordBrowserConsole, browserConsole, signUpWithInvite
} = require('./helpers/selfhost-helpers');

const LIVE_AI = process.env.SELFHOST_LIVE_AI === '1';

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let context: BrowserContext;
let account: { email: string; password: string };
let projectName = '';

test.beforeAll(async ({ browser }: { browser: Browser }) => {
 test.setTimeout(240000);
 test.skip(!fs.existsSync(path.join(SELFHOST_INSTALL_PATH, '.env')), 'self-hosted install fixture is not provisioned');
 // One shared context for the serial flows; record it so CI keeps a proof video of the whole run.
 // playwright-determinism: allow - one fresh account per run on the disposable self-host stack; no stored state exists to share.
 context = await browser.newContext({ // playwright-determinism: allow - disposable self-host stack, one fresh account per run
  recordVideo: { dir: path.join(test.info().project.outputDir, 'selfhost-workshop-flows-video') }
 });
 await enableLiveFlag(context);
 page = await context.newPage();
 recordBrowserConsole(page);
 account = await signUpWithInvite(page, 'workshop');
});

test.afterAll(async () => {
 await context?.close();
});

test.afterEach(async () => {
 const testInfo = test.info();
 if (testInfo.status === testInfo.expectedStatus) return;
 const lines = browserConsole.get(page) ?? [];
 console.log(`Browser console for "${testInfo.title}" (last 60):\n${lines.slice(-60).join('\n')}`);
});

// contract-test: supporting surface=gui.web assertions=projects.items.quick-create
test('self-hosted /new opens Project quick-create and saves a document', async () => {
 test.setTimeout(240000);
 projectName = naturalProjectName('Workshop planning');
 const projectId = await createProject(page, projectName);
 await page.goto('/new', { waitUntil: 'domcontentloaded' });
 await submitQuickCreate(page, 'document', 'Welcome remarks', projectId);
 await expect(page.getByTestId('project-embed-viewer').getByTestId('live-header-status'))
  .toHaveAttribute('data-status', 'saved', { timeout: 30000 });
});

// contract-test: supporting surface=gui.web assertions=language-preferences.manual-choice
test('self-hosted language setting persists after reload', async () => {
 test.setTimeout(150000);
 await page.goto('/#settings/account');
 await expect(page.getByTestId('account-language')).toBeVisible({ timeout: 30000 });
 await page.getByTestId('account-language').click();
 const saved = page.waitForResponse((response: Response) =>
  response.url().includes('/v1/settings/user/language') && response.request().method() === 'POST');
 await page.getByTestId('language-option-de').click();
 expect((await saved).ok()).toBe(true);
 await expect(page.locator('html')).toHaveAttribute('lang', 'de');
 await page.reload();
 await expect(page.getByTestId('language-option-de').locator('input')).toBeChecked({ timeout: 30000 });
 await expect(page.locator('html')).toHaveAttribute('lang', 'de');
 // Restore English so later flows read English text.
 await page.getByTestId('language-option-en').click();
 await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

if (LIVE_AI) {
 // contract-test: supporting surface=gui.web assertions=web-search.provider-error.not-configured
 test('self-hosted web search without a search key says it is not set up', async () => {
  test.setTimeout(300000);
  await page.goto('/');
  await startNewChat(page);
  await sendMessage(page, 'Use web search: what is the latest stable Rust version?');
  const error = page.getByTestId('search-error-message').first();
  await expect(error).toContainText('not set up on this server', { timeout: 240000 });
  await waitForAssistantMessage(page, { which: 'last', timeout: 240000 });
  await expect(page.locator('body')).not.toContainText(/research budget/i);
 });

 // contract-test: supporting surface=gui.web assertions=server-management.update.safety-sequence
 test('self-hosted chat accepts a file upload and the assistant answers about it', async () => {
  test.setTimeout(300000);
  await page.goto('/');
  await startNewChat(page);
  await page.getByTestId('message-file-input').setInputFiles({
   name: 'workshop-notes.txt',
   mimeType: 'text/plain',
   buffer: Buffer.from('Workshop notes\nThe secret code word is heron-4821.\n')
  });
  await expect(page.getByText('workshop-notes.txt').first()).toBeVisible({ timeout: 30000 });
  await sendMessage(page, 'What is the secret code word in the attached file? Reply with the word only.');
  await waitForAssistantMessage(page, { which: 'last', contains: /heron-4821/i, timeout: 240000 });
 });
}

// contract-test: supporting surface=cli assertions=server-management.update.safety-sequence
test('self-hosted chat and its text survive a server restart', async () => {
 test.setTimeout(600000);
 await page.goto('/');
 await startNewChat(page);
 const prompt = 'Remember this harbour lantern note for after the restart.';
 let reply = '';
 if (LIVE_AI) {
  await sendMessage(page, prompt);
  const answer = await waitForAssistantMessage(page, { which: 'last', timeout: 240000 });
  reply = ((await answer.textContent()) || '').trim();
  await expect(page.getByText(prompt).first()).toBeVisible();
 } else {
  // The CI install has no AI provider key: the server refuses the send. The visitor must see why
  // in front of every other notice, with the command that fixes it, and keep the text in the input.
  const editor = page.getByTestId('message-editor');
  await editor.click();
  await page.keyboard.insertText(prompt);
  await page.getByTestId('composer-send-button').click();
  const front = page.getByTestId('notification-stack-item').first();
  await expect(front).toContainText('AI models not set up', { timeout: 30000 });
  await expect(front).toContainText('openmates server ai key openrouter');
  await test.info().attach('no-ai-key-notice', { body: await page.screenshot(), contentType: 'image/png' });
  await expect(editor).toContainText(prompt);
 }
 const chatUrl = page.url();

 runOpenMatesServer(['restart'], { stdio: 'inherit', timeout: 480000 });
 await expect.poll(async () => {
  try {
   return (await fetch(`${SELFHOST_API_URL}/v1/health`)).ok;
  } catch {
   return false;
  }
 }, { timeout: 240000, intervals: [2000, 5000] }).toBe(true);

 await page.goto(chatUrl);
 const profile = page.getByTestId('profile-container');
 await expect(profile.or(page.getByTestId('login-tabs'))).toBeVisible({ timeout: 90000 });
 if (!(await profile.isVisible())) {
  await loginToTestAccount(page, () => {}, async () => {}, {
   preserveCurrentUrl: true,
   credentials: { email: account.email, password: account.password, otpKey: '' }
  });
 }
 if (LIVE_AI) await expect(page.getByText(prompt).first()).toBeVisible({ timeout: 90000 });
 if (projectName) {
  // Server-stored, client-encrypted Project data must still decrypt after the restart.
  await page.goto('/projects');
  await expect(page.getByTestId('projects-page')).toBeVisible({ timeout: 60000 });
  await expect(page.getByText(projectName).first()).toBeVisible({ timeout: 60000 });
 }
 if (reply) await expect(page.getByText(reply.slice(0, 40)).first()).toBeVisible({ timeout: 30000 });
});
