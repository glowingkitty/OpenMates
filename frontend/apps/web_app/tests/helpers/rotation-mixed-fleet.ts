/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any -- Playwright helpers expose CommonJS exports; CLI JSON output and Team rows are untyped. */
/**
 * Mixed-fleet Team key rotation (post-quantum hybrid envelopes, plan step 3),
 * shared by the two rotation specs; each spec runs one rotation so its job
 * fits the CI time limit next to the in-test release build of the new CLI.
 *
 * The NEW client is the native CLI built from this source (Rust core,
 * announces `pq-envelopes-v2`, seals and claims OMTK2); the OLD client is the
 * released native CLI openmates-v0.1.0-alpha.2 (v1 only: claims through OMTK1,
 * never announces the capability). The owner removes bob in the web app and
 * the owner's new CLI rotates the Team key (the web app has no Team key
 * rotation yet). Alice runs both CLIs.
 *  - `new-first`: alice's new CLI claims through OMTK2, reads the chat from
 *    before the rotation (previous-key chain) and writes; her old CLI reads
 *    that write off the re-wrapped key.
 *  - `old-first`: alice's old CLI claims through OMTK1 by writing and reads its
 *    write; her new CLI reads it and the chat from before the rotation, and the
 *    owner's web app reads the old client's write.
 * Released alpha.2 never opens a chat from before a rotation (it ignores the
 * previous-key chain, fixed in the core since), so it only reads chats written
 * after the rotation. Bob reads nothing afterwards. No AI is invoked.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { createDirectChatFixture } from './direct-chat-fixture';
import { alpha2Env, installAlpha2Cli, pairAlpha2, runAlpha2 } from './alpha2-cli';

const { expect } = require('./cookie-audit');
const { loginToTestAccount } = require('./chat-test-helpers');
const { getE2EDebugUrl, getTestAccount } = require('../signup-flow-helpers');
const { parseCliJson, workflowApiUrl } = require('./workflow-cli-e2e-helpers');
const { buildRustCli } = require('./rust-cli-terminal');

export type FirstClaimer = 'new-first' | 'old-first';

const apiUrl = workflowApiUrl();
const idPath = (id: string) => encodeURIComponent(id);

async function teamRow(page: Page, teamId: string): Promise<any> {
  const response = await page.request.get(`${apiUrl}/v1/teams/${idPath(teamId)}`, { headers: { 'Cache-Control': 'no-cache' } });
  expect(response.ok(), 'Member must read its own Team row').toBe(true);
  const body = await response.json();
  return body.team ?? body;
}

export async function runMixedFleetRotation(page: Page, browser: Browser, testInfo: TestInfo, mode: FirstClaimer): Promise<void> {
  const accounts = [1, 2, 3].map((slot) => getTestAccount(slot));
  for (const account of accounts) expect(account.email && account.password && account.otpKey, 'Three CI accounts must be provisioned').toBeTruthy();
  expect(new Set(accounts.map((account) => account.email)).size, 'Accounts must be distinct').toBe(3);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pq-rotation-alpha2-'));
  const progressFile = testInfo.outputPath('progress.log');
  const started = Date.now();
  // Timestamped steps in the output folder survive a CI kill (the JSON report does not).
  const progress = (step: string) => fs.appendFileSync(progressFile, `+${Math.round((Date.now() - started) / 1000)}s ${step}\n`);
  const tag = randomUUID().slice(0, 8);
  const beforeLine = `Harbour inventory before the rotation ${tag}`;
  const afterLine = `Harbour inventory written after the rotation ${tag}`;
  let fixture: Awaited<ReturnType<typeof createDirectChatFixture>> | undefined;
  let failure: unknown;
  try {
    const binary = await installAlpha2Cli(path.join(workDir, 'alpha2'));
    progress('alpha.2 installed');
    const current: string = buildRustCli(testInfo);
    progress('new CLI built');
    fixture = await createDirectChatFixture(browser, page, testInfo, accounts as any);
    progress('Team fixture ready');
    const { teamId, alice, bob } = fixture;
    const appUrl = new URL(alice.page.url()).origin;
    const homeFor = (name: string) => {
      const home = path.join(workDir, name);
      fs.mkdirSync(home, { recursive: true });
      return alpha2Env(home, apiUrl, appUrl);
    };
    const clients = {
      aliceOld: { binary, env: homeFor('alice-alpha2'), label: 'alice-old' },
      aliceNew: { binary: current, env: homeFor('alice-native'), label: 'alice-new' },
      ownerNew: { binary: current, env: homeFor('owner-native'), label: 'owner-new' },
    };
    type Cli = typeof clients.aliceOld;

    /** Run one CLI invocation; the plain command output is attached. */
    const cli = async (client: Cli, args: string[], label: string): Promise<any> => {
      const result = await runAlpha2(client.binary, client.env, [...args, '--json']);
      progress(`${client.label} ${label} exit ${result.code}`);
      await testInfo.attach(`${client.label}-${label}`, {
        body: `$ openmates ${args.join(' ')} --json\nexit ${result.code}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}\n`,
        contentType: 'text/plain',
      });
      return parseCliJson(result, `${client.label} ${label}`);
    };
    const write = async (client: Cli, line: string, label: string): Promise<string> => {
      const sent = await cli(client, ['chats', 'new', line, '--team', teamId, '--no-pii-detection', '--response-timeout-seconds', '5'], label);
      const id = String(sent.chatId ?? '');
      expect(id, `${client.label} must create a Team chat (${label})`).toBeTruthy();
      return id;
    };
    const showsLine = async (client: Cli, id: string, line: string, label: string): Promise<void> => {
      const shown = await cli(client, ['chats', 'show', id, '--team', teamId, '--all'], label);
      expect(JSON.stringify(shown.messages), `${client.label} must read the Team chat (${label})`).toContain(line);
    };

    for (const [client, signedIn] of [[clients.aliceOld, alice.page], [clients.aliceNew, alice.page], [clients.ownerNew, page]] as const) {
      await testInfo.attach(`${client.label}-pair-login`, { body: await pairAlpha2(client.binary, client.env, signedIn), contentType: 'text/plain' });
      progress(`${client.label} paired`);
    }
    // Alice's old client writes before the rotation.
    const chatId = await write(clients.aliceOld, beforeLine, 'send-before-rotation');
    expect((await teamRow(alice.page, teamId)).team_key_epoch ?? 1).toBe(1);

    // The owner removes bob in the web app; the owner's new CLI rotates on its Team list.
    await bob.context!.close();
    await page.goto(getE2EDebugUrl(`/#settings/teams/${teamId}/members/${bob.userId}`));
    await page.getByRole('checkbox', { name: /lose access/i }).click();
    const removed = page.waitForResponse((r) => r.request().method() === 'POST' && /\/members\/[^/]+\/remove$/.test(new URL(r.url()).pathname) && r.ok());
    await page.getByTestId('team-member-remove').click();
    await removed;
    progress('bob removed');
    const pending = await (await page.request.get(`${apiUrl}/v1/teams/${idPath(teamId)}/key-rotation`)).json();
    expect(`${pending.rotation_pending}:${pending.team_key_epoch}`, 'Removal must mark the Team for rotation').toBe('true:1');
    await cli(clients.ownerNew, ['teams', 'list'], 'owner-rotates');
    const rotated = await (await page.request.get(`${apiUrl}/v1/teams/${idPath(teamId)}/key-rotation`)).json();
    expect(`${rotated.rotation_pending}:${rotated.team_key_epoch}`, "The owner's new CLI must rotate the Team key to epoch 2").toBe('false:2');
    const row = await teamRow(alice.page, teamId);
    expect(String(row.encrypted_team_key ?? ''), 'Alice must hold a sealed OMTK1 copy for her old client').toMatch(/^OMTK1\./);
    expect(String(row.encrypted_team_key_v2 ?? ''), 'Alice must hold an OMTK2 copy for her new client').toMatch(/^OMTK2\./);

    let readable = [chatId];
    if (mode === 'new-first') {
      await showsLine(clients.aliceNew, chatId, beforeLine, 'new-client-claims-and-reads-pre-rotation-chat');
      const claimed = await teamRow(alice.page, teamId);
      expect(String(claimed.encrypted_team_key_v2 ?? ''), 'The new client claim must delete its sealed OMTK2 copy').toBe('');
      expect(String(claimed.encrypted_team_key ?? ''), 'The claim must leave a master-key wrapper, not a sealed copy').not.toMatch(/^OMTK[12]\./);
      const midChatId = await write(clients.aliceNew, afterLine, 'new-client-writes');
      await showsLine(clients.aliceOld, midChatId, afterLine, 'old-client-reads-new-client-write');
      readable = [chatId, midChatId];
    } else {
      const afterChatId = await write(clients.aliceOld, afterLine, 'old-client-claims-and-writes');
      const claimed = await teamRow(alice.page, teamId);
      expect(String(claimed.encrypted_team_key ?? ''), 'The old client claim must leave a master-key wrapper').not.toMatch(/^OMTK[12]\./);
      expect(String(claimed.encrypted_team_key_v2 ?? ''), 'A claim must delete every sealed copy, the OMTK2 one included').toBe('');
      await showsLine(clients.aliceOld, afterChatId, afterLine, 'old-client-reads-own-write');
      await showsLine(clients.aliceNew, afterChatId, afterLine, 'new-client-reads-old-client-write');
      await showsLine(clients.aliceNew, chatId, beforeLine, 'new-client-reads-pre-rotation-chat');
      // The owner's wrapper is master-wrapped by its own rotation, so the web app opens the old client's write.
      await page.goto(getE2EDebugUrl(`/#chat-id=${idPath(afterChatId)}&team-id=${idPath(teamId)}`));
      await expect(page.getByText(afterLine).first()).toBeVisible({ timeout: 90_000 });
      await testInfo.attach('owner-web-reads-old-client-write', { body: await page.screenshot(), contentType: 'image/png' });
      progress('owner web read the old client write');
      readable = [chatId, afterChatId];
    }

    // Bob must read nothing of the Team after the removal.
    const bobPage = await browser.newPage();
    try {
      await loginToTestAccount(bobPage, undefined, undefined, { credentials: accounts[2] });
      for (const id of readable) {
        const denied = await bobPage.request.get(`${apiUrl}/v1/chats/${idPath(id)}/messages/window?team_id=${idPath(teamId)}&limit=30`);
        expect([403, 404], 'Removed member must be denied Team chat content').toContain(denied.status());
      }
      expect([403, 404]).toContain((await bobPage.request.get(`${apiUrl}/v1/teams/${idPath(teamId)}`)).status());
    } finally {
      await bobPage.close();
    }
    progress('bob locked out');
  } catch (error) {
    failure = error;
  }
  {
    const cleanup: unknown[] = [];
    try { await fixture?.close(); } catch (error) { cleanup.push(error); }
    fs.rmSync(workDir, { recursive: true, force: true });
    // Playwright prints only an AggregateError's own message, so rethrow the
    // original failure and name any cleanup errors in its message.
    if (cleanup.length) console.error('Mixed-fleet Team key rotation failed: cleanup errors', cleanup.map((e) => String((e as Error)?.stack ?? e)));
    if (failure) throw failure;
    if (cleanup.length) throw new Error(`Mixed-fleet Team key rotation failed during cleanup: ${cleanup.map((e) => String((e as Error)?.message ?? e)).join('; ')}`);
  }
}
