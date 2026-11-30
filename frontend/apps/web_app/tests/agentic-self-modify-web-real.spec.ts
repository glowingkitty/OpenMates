/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// playwright-account: required reason=real_ai_personal_dev_only
/**
 * Real-inference, dev-only proof that OpenMates can modify OpenMates: in the Project of the
 * OpenMates repository on a connected machine (the dev server, hosted with
 * `openmates remote-access --publish-landed`), one chat adds a small test message at the bottom
 * of the Settings menu, checks, commits and applies it (approved in the chat), so the change is
 * pushed to dev and visible on app.dev.openmates.org; a follow-up in the same chat removes it the
 * same way. The Settings menu is shown before, after and reverted.
 *
 * Needs the remote-access host running and connected. Run through
 * scripts/agentic_self_modify_web_real_test.py; never in CI, no mocks.
 * OPENMATES_SELF_MODIFY_PROJECT_NAME names the machine Project (default "OpenMates repository").
 */
export {};

import type { Locator, Page } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const {
  focusMessageEditor, loginToTestAccount, sendMessage, waitForAssistantMessage,
} = require('./helpers/chat-test-helpers');
const { skipIfFeaturesDisabled } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { createVideoProofRuntime, defineVideoProof } = require('./helpers/video-proof');

const L = ['web-laptop'];
const proofContract = defineVideoProof({
  id: 'agentic-self-modify-web-real',
  title: 'OpenMates modifies OpenMates: a Settings test message added and removed on dev',
  surface: 'web',
  devices: ['web-laptop'],
  domain: 'app.dev.openmates.org',
  transcript: [
    { id: 'before', text: 'The Settings menu before the change.', checkpoint: 'settings-before', devices: L },
    { id: 'add', text: 'In a chat of the OpenMates repository Project, the assistant adds the test message, checks, commits and applies it after approval.', checkpoint: 'add-applied', devices: L },
    { id: 'after', text: 'Once dev has deployed the pushed commit, the test message shows at the bottom of the Settings menu.', checkpoint: 'settings-after', devices: L },
    { id: 'remove', text: 'A follow-up in the same chat removes the message the same way.', checkpoint: 'remove-applied', devices: L },
    { id: 'reverted', text: 'After the next dev deploy the Settings menu is back to how it was.', checkpoint: 'settings-reverted', devices: L },
  ],
  assertions: [
    { id: 'self_modify.add_applied', checkpoint: 'add-applied', visual: 'The reply reports the commit and that it was pushed.', devices: L },
    { id: 'self_modify.visible', checkpoint: 'settings-after', visual: 'A new test message is at the bottom of the Settings menu.', devices: L },
    { id: 'self_modify.remove_applied', checkpoint: 'remove-applied', visual: 'The reply reports the revert commit and that it was pushed.', devices: L },
    { id: 'self_modify.reverted', checkpoint: 'settings-reverted', visual: 'The Settings menu no longer shows the test message.', devices: L },
  ],
  tutorial: { readingWordsPerSecond: 2.5, minimumHoldMs: 1800, maximumHoldMs: 5000 },
});

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const PROJECT_NAME = process.env.OPENMATES_SELF_MODIFY_PROJECT_NAME || 'OpenMates repository';
const TURN_TIMEOUT = 1_200_000;
// Vercel builds dev from GitHub after each push; a build takes several minutes.
const DEPLOY_TIMEOUT = 1_800_000;
// Model order (owner, 30 Nov): Gemini by default; Mercury 3 when Gemini is capped
// (OPENMATES_PROOF_SELF_MODIFY_MODEL_QUERY=mercury-3 OPENMATES_PROOF_SELF_MODIFY_MODEL_NAME="Mercury 3");
// then another cheap model. Never a Claude model for this proof.
const MODEL_QUERY = process.env.OPENMATES_PROOF_SELF_MODIFY_MODEL_QUERY || 'gemini-3.8-flash';
const MODEL_DISPLAY = process.env.OPENMATES_PROOF_SELF_MODIFY_MODEL_NAME || '';
if (/claude/i.test(`${MODEL_QUERY} ${MODEL_DISPLAY}`)) throw new Error('Proofs never run on a Claude model (owner, 30 Nov)');
const MODEL_NAME = MODEL_DISPLAY
  ? new RegExp(MODEL_DISPLAY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  : /Gemini 3\.8 Flash/i;
const ADD = 'Add a small test message at the bottom of the Settings menu.';
const REMOVE = 'Remove that test message again.';
// Commands the proof approves on the machine: checks, tests and read-only inspection. Anything
// else (installs, network, deletes, pushes) is declined so the proof never runs other commands.
const ALLOWED_COMMAND = /\b(test|check|lint|svelte-check|tsc|eslint|prettier|vitest|grep|rg|cat|ls|head|tail|wc|diff|status|log|show|node)\b/i;
const DENIED_COMMAND = /\b(rm|curl|wget|install|add|push|reset|checkout|clean|sudo|chmod|mv)\b/i;

function requireDirectDevRealInference(): void {
  // Only the dev harness sets OPENMATES_PROOF_REAL_DEV (its E2B sandbox sets CI=1 for tooling).
  const harnessRun = process.env.OPENMATES_PROOF_REAL_DEV === '1';
  if (process.env.GITHUB_ACTIONS || process.env.OPENMATES_CI_ISOLATED === '1' || (process.env.CI && !harnessRun)) {
    throw new Error('Real-inference self-modify proof is dev-only and must never run in CI.');
  }
  if (process.env.E2E_USE_MOCKS || process.env.E2E_USE_LIVE_MOCKS) {
    throw new Error('This proof requires real inference; mock replay must be disabled.');
  }
  if (!new URL(BASE_URL).hostname.includes('.dev.')) {
    throw new Error('This proof may target only the dev web host.');
  }
}

async function shot(page: Page, testInfo: any, name: string): Promise<void> {
  const body = await page.screenshot();
  await testInfo.attach(name, { body, contentType: 'image/png' });
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

function lastAssistant(page: Page): Locator {
  return page.getByTestId('message-assistant').last();
}

/** Opens the Settings menu, scrolls to its bottom and returns its visible lines. */
async function settingsLines(page: Page): Promise<string[]> {
  const menu = page.getByTestId('settings-menu');
  if (!(await menu.isVisible().catch(() => false)) || (await menu.evaluate((el) => getComputedStyle(el).opacity)) === '0') {
    await page.locator('[data-testid="profile-container"][role="button"]').click();
  }
  await expect(menu).toBeVisible({ timeout: 30_000 });
  await expect(menu).toHaveCSS('opacity', '1', { timeout: 30_000 });
  const footer = page.getByTestId('settings-footer');
  if (await footer.count() > 0) {
    await footer.scrollIntoViewIfNeeded();
    await expect(footer).toBeInViewport({ timeout: 30_000 });
  }
  const text = await menu.innerText();
  // The credits balance changes on its own while the chat runs; it is never the added message.
  return text.split('\n').map((line) => line.trim()).filter((line) => line && !/\bcredits?\b/i.test(line));
}

async function closeSettings(page: Page): Promise<void> {
  const close = page.getByTestId('icon-button-close');
  if (await close.isVisible().catch(() => false)) {
    await close.click();
    await expect(close).toBeHidden({ timeout: 30_000 });
  }
}

/** Opens the machine Project through in-app navigation. */
async function openProject(page: Page): Promise<void> {
  await page.getByTestId('projects-nav-link').click();
  await expect(page.getByTestId('projects-page')).toBeVisible({ timeout: 60_000 });
  const card = page.getByTestId('project-landing-card').filter({ hasText: PROJECT_NAME }).first();
  await expect(card, `machine Project "${PROJECT_NAME}"`).toBeVisible({ timeout: 60_000 });
  await card.click();
  await expect(page.getByTestId('project-workspace-header')).toBeVisible({ timeout: 60_000 });
}

/** Approves pending file and apply cards; approves check commands and declines anything else. */
async function approvePending(page: Page, testInfo: any, approvals: string[]): Promise<void> {
  const writes = page.locator('[data-testid="project-file-approval-card"][data-status="pending"]');
  let pending = await writes.count();
  while (pending > 0) {
    const card = writes.last();
    approvals.push(((await card.innerText().catch(() => '')) || '').split('\n').slice(0, 2).join(' | '));
    console.log(`[self-modify] ${new Date().toISOString()} approving file card: ${approvals[approvals.length - 1]}`);
    // The exact patch (JSON keeps whitespace) so a refused patch can be reproduced in a unit test.
    const diff = card.getByTestId('project-file-change-diff');
    if (await diff.count() > 0) console.log(`[self-modify] card diff: ${JSON.stringify(await diff.textContent())}`);
    await card.getByTestId('project-file-approve').click();
    await expect(writes).toHaveCount(pending - 1, { timeout: 60_000 });
    pending = await writes.count();
  }
  const command = page.locator('[data-testid="remote-command-review-card"]')
    .filter({ has: page.getByTestId('remote-command-approve') }).last();
  if (await command.count() > 0 && await command.getByTestId('remote-command-approve').isVisible()) {
    const argv = (await command.getByTestId('remote-command-argv').textContent()) ?? '';
    await shot(page, testInfo, `command-review-${approvals.length}`);
    const allowed = ALLOWED_COMMAND.test(argv) && !DENIED_COMMAND.test(argv);
    approvals.push(`${allowed ? 'approved' : 'declined'} command: ${argv}`);
    await command.getByTestId(allowed ? 'remote-command-approve' : 'remote-command-reject').click();
  }
}

/** The turn is over when it has answer text and nothing is busy for 10 s; approvals are answered meanwhile. */
async function waitForTurn(page: Page, testInfo: any, approvals: string[]): Promise<void> {
  await waitForAssistantMessage(page, { timeout: TURN_TIMEOUT });
  const busy = page.locator('[data-testid="stop-processing-button"]:visible, [data-testid="typing-indicator"]:visible');
  let idleSince = 0;
  await expect.poll(async () => {
    await approvePending(page, testInfo, approvals);
    const text = (await lastAssistant(page).innerText()).replace(/generated by[^\n]*/gi, '').replace(/\s+/g, ' ').trim();
    if (await busy.count() > 0 || text.length < 40) { idleSince = 0; return false; }
    idleSince ||= Date.now();
    return Date.now() - idleSince >= 10_000;
  }, { timeout: TURN_TIMEOUT, intervals: [2_000] }).toBe(true);
  const generatedBy = lastAssistant(page).getByTestId('generated-by');
  await expect(generatedBy).toBeVisible({ timeout: 120_000 });
  await expect(generatedBy).toContainText(MODEL_NAME);
}

async function send(page: Page, prompt: string, kind = 'follow-up'): Promise<void> {
  const editor = page.getByTestId('message-editor');
  await focusMessageEditor(editor);
  await page.keyboard.press('End');
  // Real dev proofs pin the model (testing rules) and fail if the reply used another one.
  await page.keyboard.insertText(` @${MODEL_QUERY}`);
  const dropdown = page.getByTestId('mention-dropdown');
  await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL_NAME }).first())
    .toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Tab');
  await expect(dropdown).not.toBeVisible({ timeout: 3_000 });
  await sendMessage(page, ` ${prompt}`, undefined, undefined, kind, { preserveExistingContent: true });
}

/** Reloads until `done(lines)` holds for the Settings menu: dev deploys the pushed commit meanwhile. */
async function waitForDeployedSettings(page: Page, done: (lines: string[]) => boolean): Promise<string[]> {
  const started = Date.now();
  let lines: string[] = [];
  while (Date.now() - started < DEPLOY_TIMEOUT) {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    const profile = page.locator('[data-testid="profile-container"][role="button"]');
    // isVisible() never waits: give the stored session time to restore before logging in again.
    const signedIn = await profile.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
    if (!signedIn) await loginToTestAccount(page);
    lines = await settingsLines(page);
    if (done(lines)) return lines;
    await closeSettings(page);
    // playwright-determinism: allow (dev deploys the pushed commit outside this page; reload at a fixed pace)
    await page.waitForTimeout(30_000);
  }
  throw new Error(`Dev did not show the expected Settings menu within ${DEPLOY_TIMEOUT / 60_000} min; last bottom lines: ${lines.slice(-6).join(' / ')}`);
}

test.describe('OpenMates modifies OpenMates on dev (real inference, dev only)', () => {
  test.describe.configure({ mode: 'serial', retries: 0 });
  test.use({ actionTimeout: 60_000, navigationTimeout: 60_000 });

  test.beforeAll(() => {
    requireDirectDevRealInference();
  });

  // contract-test: direct surface=gui.web assertions=projects.sources.chat-worktrees
  test('laptop: add the Settings test message, see it on dev, remove it again', async ({ page }: { page: Page }, testInfo: any) => {
    test.setTimeout(7_200_000);
    test.skip(!getTestAccount().email, 'Test account credentials required.');
    await page.setViewportSize({ width: 1440, height: 900 });
    const proof = createVideoProofRuntime(proofContract, {
      device: 'web-laptop', attach: testInfo.attach.bind(testInfo), captureFrame: () => page.screenshot({ type: 'png' }),
    });
    const approvals: string[] = [];
    // Project job and page errors explain a stalled turn (e.g. an approval that never shows).
    page.on('console', (message) => {
      const line = message.text();
      if (message.type() === 'error' || /\[ProjectFiles\]|projectFileJob|approval/i.test(line)) {
        console.log(`[browser] ${new Date().toISOString()} ${message.type()} ${line.slice(0, 500)}`);
      }
    });
    page.on('pageerror', (error) => console.log(`[browser] ${new Date().toISOString()} pageerror ${String(error).slice(0, 500)}`));
    await skipIfFeaturesDisabled(test, page, ['platform:projects']);
    await loginToTestAccount(page);

    // Before.
    const before = await settingsLines(page);
    // A leftover message from an earlier failed run would hide the new one: start from a clean menu.
    expect(before.filter((line) => /test message/i.test(line)), 'Settings already shows a test message on dev').toEqual([]);
    await proof.checkpoint('settings-before');
    await shot(page, testInfo, '00-settings-before');
    await closeSettings(page);

    // 1. Add the message in a new chat of the machine Project.
    await openProject(page);
    await page.getByTestId('project-tab-folders').click();
    await expect(page.getByTestId('project-folders-panel')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('project-folder-create-menu-button').click();
    await expect(page.getByTestId('project-create-menu')).toBeVisible();
    await page.getByTestId('project-create-chat').click();
    const messageEditor = page.getByTestId('message-editor');
    await expect(messageEditor).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('message-field').click();
    await expect(messageEditor.locator('[data-type="generic-mention"].mention-project'))
      .toContainText(PROJECT_NAME, { timeout: 10_000 });
    await send(page, ADD, 'project-chat');
    await waitForTurn(page, testInfo, approvals);
    await shot(page, testInfo, '01-add-reply');
    await proof.assert('self_modify.add_applied', () =>
      expect(lastAssistant(page)).toContainText(/push|applied|origin\/dev/i));
    await proof.checkpoint('add-applied');
    const chatUrl = page.url();

    // 2. Visible on dev once the pushed commit is deployed.
    const after = await waitForDeployedSettings(page, (lines) => lines.length > before.length
      || lines.some((line) => !before.includes(line)));
    const added = after.filter((line) => !before.includes(line));
    console.log(`[self-modify] added settings lines: ${JSON.stringify(added)}`);
    await proof.assert('self_modify.visible', async () => expect(added.length).toBeGreaterThan(0));
    await proof.checkpoint('settings-after');
    await shot(page, testInfo, '02-settings-after');
    await closeSettings(page);

    // 3. Remove it in the same chat.
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('message-assistant').first()).toBeVisible({ timeout: 120_000 });
    const replies = await page.getByTestId('message-assistant').count();
    await send(page, REMOVE);
    await expect.poll(() => page.getByTestId('message-assistant').count(), { timeout: TURN_TIMEOUT }).toBeGreaterThan(replies);
    await waitForTurn(page, testInfo, approvals);
    await shot(page, testInfo, '03-remove-reply');
    await proof.assert('self_modify.remove_applied', () =>
      expect(lastAssistant(page)).toContainText(/push|applied|origin\/dev/i));
    await proof.checkpoint('remove-applied');

    // 4. Reverted on dev.
    await waitForDeployedSettings(page, (lines) => !added.some((line) => lines.includes(line)));
    await proof.assert('self_modify.reverted', async () => expect(added.length).toBeGreaterThan(0));
    await proof.checkpoint('settings-reverted');
    await shot(page, testInfo, '04-settings-reverted');
    console.log(`[self-modify] approvals: ${JSON.stringify(approvals)}`);
    await proof.attach();
  });
});
