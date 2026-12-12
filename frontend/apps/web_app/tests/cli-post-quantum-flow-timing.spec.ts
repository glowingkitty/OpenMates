/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Post-quantum whole-flow timing for the CLI (TASK-8441 step 4).
 *
 * "Before" is the released native CLI openmates-v0.1.0-alpha.2 (classical TLS,
 * OMTK1/OMDM1 envelopes). "After" is the native CLI built from the source under
 * test (hybrid post-quantum TLS, OMTK2/OMDM2). Both are paired to the same
 * account (alice, member of a Team with two other members), each with its own
 * home, and run against the isolated stack. Every sample is one complete process
 * invocation; the two binaries alternate which goes first.
 * Flows: cold authenticated read, Team chat read, Team chat write+read back (no
 * AI is waited on), Direct chat message to a member. A flow the released CLI does
 * not support is skipped with the reason attached.
 * Gates: the CLI's own CPU time (user + sys, all client work including hybrid TLS
 * and X-Wing) may add < 50 ms at the median. Wall clock is recorded too; its
 * samples of these network-bound flows spread by about ±500 ms with server load
 * (both binaries make the same requests), so it is gated only against a gross
 * regression: more than +25% AND more than +100 ms at the median.
 */
export {};
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { createDirectChatFixture } from './helpers/direct-chat-fixture';
import { alpha2Env, installAlpha2Cli, runAlpha2 } from './helpers/alpha2-cli';
import { startRequestLogProxy } from './helpers/request-log-proxy';

const { expect, test } = require('./helpers/cookie-audit');
const { skipIfFeaturesDisabled } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { parseCliJson, workflowApiUrl } = require('./helpers/workflow-cli-e2e-helpers');
const { buildRustCli } = require('./helpers/rust-cli-terminal');

test.describe.configure({ retries: 0 });
const apiUrl = workflowApiUrl();
const PAIRS = 12;
const LIMIT_MS = 50;
const WALL_GROSS_MS = 100;
const WALL_GROSS_RATIO = 1.25;
const CPU_RUNNER = path.join(__dirname, 'helpers', 'cli_cpu_run.py');
const CPU_MARKER = /\n__CLI_CPU_MS__ ([0-9.]+)\n?$/;
const PTY_RUNNER = path.join(__dirname, 'helpers', 'cli_pty_run.py');

type Side = 'before' | 'after';
type Client = { side: Side; binary: string; env: Record<string, string | undefined> };

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Pair one CLI home with the account signed in on `page`. Both native CLIs
 * (alpha.2 included) refuse pairing without a terminal, so both run on a PTY. */
async function pair(client: Client, page: Page): Promise<void> {
  const child = spawn('python3', [PTY_RUNNER, client.binary, 'login'], { env: client.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += String(chunk); });
  child.stderr.on('data', (chunk: Buffer) => { output += String(chunk); });
  const exited = new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`${client.side} CLI pairing timed out:\n${output}`)); }, 90_000);
    child.once('close', (code) => { clearTimeout(timer); resolve(code); });
  });
  try {
    let token = '';
    await expect.poll(() => { token = output.match(/pair=([A-Z0-9]{6})/)?.[1] ?? ''; return token.length; }, { timeout: 30_000 }).toBe(6);
    await page.goto(new URL(`/#pair=${token}`, page.url()).toString());
    await page.getByTestId('pair-allow-button').click();
    const pin = (await page.getByTestId('pair-pin-display').innerText()).replace(/\s/g, '');
    expect(pin).toMatch(/^[A-Z0-9]{6}$/);
    await expect.poll(() => output.includes('Pairing PIN from the browser:'), { timeout: 30_000 }).toBe(true);
    child.stdin.write(`${pin}\n`);
    expect(await exited, `${client.side} CLI pairing failed:\n${output}`).toBe(0);
    expect(output).toContain('Logged in.');
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited.catch(() => undefined);
  }
}

// contract-test: direct surface=cli assertions=teams.direct-chat.post-quantum-envelopes
test('post-quantum CLI whole flows add under 50 ms over the released alpha.2 CLI', async (
  { page, browser }: { page: Page; browser: any }, testInfo: TestInfo,
) => {
  test.setTimeout(1_800_000);
  await skipIfFeaturesDisabled(test, page, ['platform:teams']);
  const accounts = [1, 2, 3].map((slot) => getTestAccount(slot));
  for (const account of accounts) expect(account.email && account.password && account.otpKey, 'Three CI accounts must be provisioned').toBeTruthy();

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pq-cli-timing-'));
  const tag = randomUUID().slice(0, 8);
  let fixture: Awaited<ReturnType<typeof createDirectChatFixture>> | undefined;
  let proxy: Awaited<ReturnType<typeof startRequestLogProxy>> | undefined;
  let failure: unknown;
  try {
    const alpha2 = await installAlpha2Cli(path.join(workDir, 'alpha2'));
    const current: string = buildRustCli(testInfo);
    fixture = await createDirectChatFixture(browser, page, testInfo, accounts as any);
    const { teamId, alice, bob } = fixture;
    const appUrl = new URL(alice.page.url()).origin;
    proxy = await startRequestLogProxy(apiUrl);
    const makeClient = (side: Side, binary: string): Client => {
      const home = path.join(workDir, `${side}-home`);
      fs.mkdirSync(home, { recursive: true });
      // Both CLIs talk through the same request-log proxy (sessions are bound to
      // their API URL, so it is in place from pairing on); it adds one equal
      // local hop to both sides and lets the spec list each flow's API calls.
      return { side, binary, env: alpha2Env(home, proxy!.url, appUrl) };
    };
    const clients: Record<Side, Client> = { before: makeClient('before', alpha2), after: makeClient('after', current) };
    await pair(clients.before, alice.page);
    await pair(clients.after, alice.page);

    /** One whole process invocation; returns wall-clock ms and the parsed JSON. */
    type Sample = { ms: number; cpu: number };
    const run = async (client: Client, args: string[], label: string): Promise<Sample & { json: any }> => {
      const started = performance.now();
      const result = await runAlpha2('python3', client.env, [CPU_RUNNER, client.binary, ...args, '--json']);
      const ms = performance.now() - started;
      const marker = result.stderr.match(CPU_MARKER);
      expect(marker, `${client.side} ${label}: CPU time missing`).toBeTruthy();
      result.stderr = result.stderr.replace(CPU_MARKER, '');
      return { ms, cpu: Number(marker![1]), json: parseCliJson(result, `${client.side} ${label}`) };
    };

    const seed = await run(clients.after, ['chats', 'new', `Harbour inventory timing seed ${tag}`, '--team', teamId, '--no-pii-detection', '--response-timeout-seconds', '5'], 'seed');
    const seedChatId = String(seed.json.chatId ?? '');
    expect(seedChatId, 'Seed Team chat must exist').toBeTruthy();

    type Flow = { name: string; sample: (client: Client, n: number) => Promise<Sample> };
    const flows: Flow[] = [
      { name: 'cold-authenticated-read', sample: async (c) => run(c, ['chats', 'list', '--limit', '5'], 'cold list') },
      { name: 'team-chat-read', sample: async (c) => run(c, ['chats', 'show', seedChatId, '--team', teamId, '--all'], 'team show') },
      {
        name: 'team-chat-write-and-read-back',
        sample: async (c, n) => {
          const line = `Harbour inventory ${c.side} ${n} ${tag}`;
          const started = performance.now();
          const sent = await run(c, ['chats', 'new', line, '--team', teamId, '--no-pii-detection', '--response-timeout-seconds', '5'], 'team write');
          const shown = await run(c, ['chats', 'show', String(sent.json.chatId), '--team', teamId, '--all'], 'team read back');
          expect(JSON.stringify(shown.json.messages)).toContain(line);
          return { ms: performance.now() - started, cpu: sent.cpu + shown.cpu };
        },
      },
      {
        name: 'direct-chat-member-message',
        sample: async (c, n) => run(c, ['teams', 'member', 'message', teamId, bob.userHash!, `Dock schedule ${c.side} ${n} ${tag}`], 'direct message'),
      },
    ];

    const samples: Record<string, Record<Side, Sample[]>> = {};
    const skipped: Record<string, string> = {};
    const firstUse: Record<string, Partial<Record<Side, Sample>>> = {};
    for (const flow of flows) {
      samples[flow.name] = { before: [], after: [] };
      // Warm-up (not in the medians): proves the flow works in each binary and creates the
      // Direct chat once. The first use is recorded separately as informational timing.
      firstUse[flow.name] = {};
      for (const side of ['before', 'after'] as Side[]) {
        try { firstUse[flow.name][side] = await flow.sample(clients[side], -1); }
        catch (error) {
          if (side === 'after') throw error;
          skipped[flow.name] = `alpha.2 CLI cannot run this flow: ${String(error).slice(0, 400)}`;
        }
      }
    }
    for (let pairIndex = 0; pairIndex < PAIRS; pairIndex++) {
      const order: Side[] = pairIndex % 2 === 0 ? ['before', 'after'] : ['after', 'before'];
      for (const flow of flows) {
        if (skipped[flow.name]) continue;
        for (const side of order) samples[flow.name][side].push(await flow.sample(clients[side], pairIndex));
      }
    }

    // Diagnostic (untimed): the API calls one run of each flow makes per client.
    const requests: Record<string, Record<Side, string[]>> = {};
    for (const flow of flows) {
      if (skipped[flow.name]) continue;
      requests[flow.name] = { before: [], after: [] };
      for (const side of ['before', 'after'] as Side[]) {
        proxy.take();
        const total = await flow.sample(clients[side], PAIRS);
        requests[flow.name][side] = [...proxy.take().map((r) => `+${r.at} ${r.method} ${r.path} ${r.status} ${r.ms}ms`), `total ${Math.round(total.ms)}ms cpu ${Math.round(total.cpu)}ms`];
        console.log(`PQ_CLI_REQUESTS ${flow.name} ${side} count=${requests[flow.name][side].length} ${JSON.stringify(requests[flow.name][side])}`);
      }
    }
    await testInfo.attach('pq-cli-flow-requests.json', { body: JSON.stringify(requests, null, 2), contentType: 'application/json' });

    const summary = flows.map((flow) => {
      if (skipped[flow.name]) return { flow: flow.name, skipped: skipped[flow.name] };
      const side = (key: keyof Sample, which: Side) => median(samples[flow.name][which].map((sample) => sample[key]));
      const [before, after, beforeCpu, afterCpu] = [side('ms', 'before'), side('ms', 'after'), side('cpu', 'before'), side('cpu', 'after')];
      return {
        flow: flow.name, pairs: PAIRS,
        before_ms: Math.round(before), after_ms: Math.round(after), added_ms: Math.round(after - before),
        before_cpu_ms: Math.round(beforeCpu), after_cpu_ms: Math.round(afterCpu), added_cpu_ms: Math.round(afterCpu - beforeCpu),
        first_use: firstUse[flow.name], samples: samples[flow.name],
      };
    });
    const table = ['flow'.padEnd(34) + 'before_ms  after_ms  added_ms  before_cpu  after_cpu  added_cpu', ...summary.map((row: any) => row.skipped
      ? `${row.flow.padEnd(34)}SKIPPED: ${row.skipped}`
      : `${row.flow.padEnd(34)}${String(row.before_ms).padEnd(11)}${String(row.after_ms).padEnd(10)}${String(row.added_ms).padEnd(10)}${String(row.before_cpu_ms).padEnd(12)}${String(row.after_cpu_ms).padEnd(11)}${row.added_cpu_ms}`)].join('\n');
    await testInfo.attach('pq-cli-flow-timing.json', { body: JSON.stringify({ cpu_limit_ms: LIMIT_MS, wall_gross_ms: WALL_GROSS_MS, wall_gross_ratio: WALL_GROSS_RATIO, summary }, null, 2), contentType: 'application/json' });
    await testInfo.attach('pq-cli-flow-timing.txt', { body: table + '\n', contentType: 'text/plain' });
    for (const row of summary as any[]) {
      if (row.skipped) console.log(`PQ_CLI_FLOW ${row.flow} skipped=${JSON.stringify(row.skipped)}`);
      else console.log(`PQ_CLI_FLOW ${row.flow} before_ms=${row.before_ms} after_ms=${row.after_ms} added_ms=${row.added_ms} before_cpu_ms=${row.before_cpu_ms} after_cpu_ms=${row.after_cpu_ms} added_cpu_ms=${row.added_cpu_ms}`);
    }
    for (const row of summary as any[]) {
      if (row.skipped) continue;
      expect(row.added_cpu_ms, `Flow ${row.flow} adds ${row.added_cpu_ms} ms of CLI CPU time at the median`).toBeLessThan(LIMIT_MS);
      const grossWall = row.added_ms > WALL_GROSS_MS && row.after_ms > row.before_ms * WALL_GROSS_RATIO;
      expect(grossWall, `Flow ${row.flow} wall clock regressed grossly: ${row.before_ms} -> ${row.after_ms} ms`).toBe(false);
    }
    expect(summary.some((row: any) => !row.skipped), 'At least one flow must be measured').toBe(true);
  } catch (error) {
    failure = error;
  }
  {
    const cleanup: unknown[] = [];
    try { await fixture?.close(); } catch (error) { cleanup.push(error); }
    try { await proxy?.close(); } catch (error) { cleanup.push(error); }
    fs.rmSync(workDir, { recursive: true, force: true });
    // Playwright prints only an AggregateError's own message, so rethrow the
    // original failure and name any cleanup errors in its message.
    if (cleanup.length) console.error('CLI post-quantum flow timing failed: cleanup errors', cleanup.map((e) => String((e as Error)?.stack ?? e)));
    if (failure) throw failure;
    if (cleanup.length) throw new Error(`CLI post-quantum flow timing failed during cleanup: ${cleanup.map((e) => String((e as Error)?.message ?? e)).join('; ')}`);
  }
});
