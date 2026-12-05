/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Shared helpers for the self-hosted install specs (selfhost-smoke.spec.ts and
 * selfhost-workshop-flows.spec.ts): install .env reads, the server CLI, SQL
 * against the installed database, invite-code sign-up and the session probe.
 */
import type { ExecFileSyncOptions } from 'node:child_process';
import type { ConsoleMessage, Locator, Page, Response } from '@playwright/test';

type BrowserSession = { ok: boolean; status: number; json: { success?: boolean; user?: { id?: string } } & Record<string, unknown> };

const { expect } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { getE2EDebugUrl, setToggleChecked } = require('../signup-flow-helpers');
const { openSignupInterface } = require('./chat-test-helpers');

const SELFHOST_API_URL = process.env.SELFHOST_API_URL || 'http://localhost:8000';
const SELFHOST_INSTALL_PATH = process.env.SELFHOST_INSTALL_PATH || '/tmp/openmates-selfhost';
const OPENMATES_CLI_PATH = process.env.OPENMATES_CLI_PATH || '';

function readInstallEnv(name: string): string {
 const envPath = path.join(SELFHOST_INSTALL_PATH, '.env');
 const content = fs.readFileSync(envPath, 'utf-8');
 const line = content.split('\n').find((entry: string) => entry.startsWith(`${name}=`));
 return line ? line.slice(name.length + 1).trim() : '';
}

function runOpenMatesServer(args: string[], options: ExecFileSyncOptions = {}): string {
 const serverArgs = ['server', ...args, '--path', SELFHOST_INSTALL_PATH];
 if (OPENMATES_CLI_PATH) {
  return execFileSync(process.execPath, [OPENMATES_CLI_PATH, ...serverArgs], {
   encoding: options.stdio ? undefined : 'utf-8',
   maxBuffer: 64 * 1024 * 1024,
   ...options
  });
 }
 return execFileSync('openmates', serverArgs, {
  encoding: options.stdio ? undefined : 'utf-8',
  maxBuffer: 64 * 1024 * 1024,
  ...options
 });
}

function sqlString(value: string): string {
 return `'${value.replace(/'/g, "''")}'`;
}

function runDatabaseSql(sql: string): string {
 const databaseUser = readInstallEnv('DATABASE_USERNAME') || 'directus';
 const databaseName = readInstallEnv('DATABASE_NAME') || 'directus';
 return execFileSync(
  'docker',
  ['exec', 'cms-database', 'psql', '-U', databaseUser, '-d', databaseName, '-tAc', sql],
  { encoding: 'utf-8' }
 ).trim();
}

const browserConsole = new WeakMap<object, string[]>();

function recordBrowserConsole(page: Page): void {
 if (browserConsole.has(page)) return;
 const lines: string[] = [];
 browserConsole.set(page, lines);
 page.on('console', (m: ConsoleMessage) => {
  if (['error', 'warning'].includes(m.type()) || /AuthSession|requireInviteCode|rust|worker|send|websocket|sync/i.test(m.text())) lines.push(`${m.type()}: ${m.text().slice(0, 300)}`);
 });
 page.on('pageerror', (e: Error) => lines.push(`pageerror: ${String(e).slice(0, 300)}`));
}

async function expectInviteInput(page: Page, timeout: number): Promise<Locator> {
 const inviteInput = page.locator('input[maxlength="14"]').first();
 try {
  await expect(inviteInput).toBeVisible({ timeout });
 } catch (error) {
  // Name the cause: the session answer decides whether the invite field shows.
  const session = await getBrowserSession(page).catch((e: Error) => ({ error: String(e) }));
  const logs = (browserConsole.get(page) || []).slice(-25).join('\n');
  throw new Error(`Invite field missing; /v1/auth/session returned ${JSON.stringify(session).slice(0, 600)}.\nBrowser console:\n${logs}\n${error}`);
 }
 return inviteInput;
}

async function completeRequiredInvite(page: Page, inviteCode: string): Promise<void> {
 const signupForm = page.locator('form').filter({ has: page.locator('input[autocomplete="username"]') });
 // The self-host fixture stays in invite_only mode after admin promotion.
 // Its form can briefly appear before the session response supplies that rule.
 const inviteInput = await expectInviteInput(page, 15000);
 await inviteInput.fill(inviteCode);
 // The invite screen also renders a newsletter email input; wait for the
 // account form after real invite validation.
 await expect(signupForm.locator('input[autocomplete="email"]')).toBeVisible({ timeout: 15000 });
}

async function getBrowserSession(page: Page): Promise<BrowserSession> {
 return page.evaluate(async (apiUrl: string) => {
  const sessionId = sessionStorage.getItem('session_id');
  const response = await fetch(`${apiUrl}/v1/auth/session`, {
   method: 'POST',
   headers: {
    'Content-Type': 'application/json'
   },
   body: JSON.stringify({ session_id: sessionId }),
   credentials: 'include'
  });
  return {
   ok: response.ok,
   status: response.status,
   json: await response.json()
  };
 }, SELFHOST_API_URL);
}

async function waitForUserSession(page: Page, userId?: string): Promise<BrowserSession | null> {
 let latestSession: BrowserSession | null = null;
 await expect.poll(async () => {
  latestSession = await getBrowserSession(page);
  return latestSession?.ok && latestSession.json?.success &&
   (!userId || latestSession?.json?.user?.id === userId);
 }, { timeout: 45000, intervals: [500, 1000, 2000] }).toBe(true);
 return latestSession;
}

/** Insert a one-use invite code and sign a fresh password account up through the UI. */
async function signUpWithInvite(page: Page, label: string): Promise<{ email: string; username: string; password: string; userId: string }> {
 const stamp = Date.now();
 const email = `selfhost-${label}-${stamp}@example.test`;
 const username = `${label.slice(0, 4)}_${stamp.toString(36).slice(-8)}`;
 const password = `Workshop-${stamp}-Aa!`;
 const inviteCode = `${String(stamp).slice(-4)}-${String(stamp + 3).slice(-4)}-${String(stamp + 5).slice(-4)}`;
 runDatabaseSql(`INSERT INTO invite_codes (id, code, remaining_uses) VALUES (gen_random_uuid(), ${sqlString(inviteCode)}, 1)`);
 await page.goto(getE2EDebugUrl('/'));
 await openSignupInterface(page, 30000);
 await page.getByTestId('tab-signup').click();
 await completeRequiredInvite(page, inviteCode);
 await page.locator('input[autocomplete="email"]').fill(email);
 await page.locator('input[autocomplete="username"]').fill(username);
 await setToggleChecked(page.locator('#terms-agreed-toggle'), true);
 await setToggleChecked(page.locator('#privacy-agreed-toggle'), true);
 await setToggleChecked(page.locator('#stayLoggedIn'), true);
 const createAccountButton = page.getByRole('button', { name: /create new account/i });
 await expect(createAccountButton).toBeEnabled({ timeout: 20000 });
 await createAccountButton.click();
 await page.locator('#signup-password-option').click({ timeout: 15000 });
 const passwordInputs = page.locator('input[autocomplete="new-password"]');
 await expect(passwordInputs).toHaveCount(2, { timeout: 10000 });
 await passwordInputs.nth(0).fill(password);
 await passwordInputs.nth(1).fill(password);
 const setupResponse = page.waitForResponse((response: Response) =>
  response.url().endsWith('/v1/auth/setup_password') && response.request().method() === 'POST', { timeout: 60000 });
 await page.locator('#signup-password-continue').click({ timeout: 10000 });
 const setupBody = await (await setupResponse).json();
 expect(setupBody.success, JSON.stringify(setupBody)).toBe(true);
 await waitForUserSession(page, setupBody.user?.id);
 await expect(page.getByTestId('profile-container')).toBeVisible({ timeout: 45000 });
 return { email, username, password, userId: setupBody.user?.id };
}

module.exports = {
 SELFHOST_API_URL,
 SELFHOST_INSTALL_PATH,
 readInstallEnv,
 runOpenMatesServer,
 sqlString,
 runDatabaseSql,
 browserConsole,
 recordBrowserConsole,
 expectInviteInput,
 completeRequiredInvite,
 getBrowserSession,
 waitForUserSession,
 signUpWithInvite
};
