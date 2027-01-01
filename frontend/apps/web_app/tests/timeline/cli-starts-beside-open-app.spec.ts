/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// contract-test-file: tooling
/**
 * A chat started from the command line ends without an error while the web app of the same account
 * is open. Both clients then receive the answer and both save its results; whoever comes second
 * must accept what is already saved.
 *
 * Real isolated stack, real command line client, committed fixture answers with saved results.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { pairDirectChatCli } = require('../helpers/direct-chat-cli');
const { workflowCliEnv } = require('../helpers/workflow-cli-e2e-helpers');
const { cliSpawnArgs, deriveApiUrl } = require('../helpers/cli-test-helpers');
const { apiWarnings } = require('./helpers/isolated-chat-dates');

const { email, password, otpKey } = getTestAccount();
const CLI = path.resolve(__dirname, '../../../../packages/openmates-cli/dist/cli.js');
/** Questions whose committed answers save results. */
const QUESTIONS: ReadonlyArray<readonly [string, string]> = [
	['Train connections Berlin to Munich on Friday', 'travel_train_web'],
	['Ruins worth visiting near Berlin', 'maps_discovery_web'],
	['Find cafes in Berlin Mitte for Saturday', 'maps_search_web'],
	['Write a Python function that reads a CSV file', 'code_gen_turn1']
];
/** The server lets three chats of one account be busy; two at a time stays below that. */
const AT_ONCE = 2;
const STARTS = 32;

type Start = { fixture: string; at: string; code: number | null; error: string };

/** Ids cut short, no addresses and no long values (keys, ciphertext). */
const safe = (text: string): string =>
	text
		.replace(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '$1')
		.replace(/\S+@\S+/g, '<address>')
		.replace(/[A-Za-z0-9+/=_-]{32,}/g, '<value>')
		.replace(/\s+/g, ' ');

function startChat(apiUrl: string, home: string, [question, fixture]: readonly [string, string]): Promise<Start> {
	return new Promise((resolve) => {
		const at = new Date().toISOString();
		const child = spawn(...cliSpawnArgs(['chats', 'new', withMockMarker(question, fixture), '--json'], CLI), {
			env: workflowCliEnv(apiUrl, home), stdio: ['ignore', 'pipe', 'pipe']
		});
		let output = '';
		for (const stream of [child.stdout, child.stderr]) {
			stream.on('data', (part: Buffer) => { output += part.toString(); });
		}
		const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
		child.on('close', (code: number | null) => {
			clearTimeout(timer);
			resolve({ fixture, at, code, error: code === 0 ? '' : safe(output).slice(-700) });
		});
	});
}

test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/cli-starts-beside-open-app.spec.ts'));
test.describe.configure({ retries: 0 });

test('chats started from the command line end without an error while the web app is open', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const baseUrl = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
	const apiUrl = process.env.PLAYWRIGHT_TEST_API_URL || deriveApiUrl(baseUrl);
	const homes: string[] = Array.from({ length: AT_ONCE }, () => mkdtempSync(path.join(tmpdir(), 'cli-beside-app-')));
	try {
		for (const home of homes) await pairDirectChatCli(page, apiUrl, home, CLI);
		await page.goto(`${baseUrl}/?day=day`);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });

		const began = new Date().toISOString();
		const starts: Start[] = [];
		let next = 0;
		await Promise.all(homes.map(async (home) => {
			while (next < STARTS) starts.push(await startChat(apiUrl, home, QUESTIONS[next++ % QUESTIONS.length]));
		}));
		const failed = starts.filter((start) => start.code !== 0);
		await testInfo.attach('starts.json', { body: JSON.stringify(starts, null, 2), contentType: 'application/json' });
		console.log(`[cli-starts] ${starts.length} started, ${failed.length} ended with an error`);
		for (const start of failed) console.log(`[cli-starts] ${JSON.stringify(start)}`);
		if (failed.length) {
			const refused = (apiWarnings(began) as string[]).filter((line) => /embed|recovery/i.test(line));
			for (const line of new Set(refused.map((text) => safe(text).slice(0, 420)))) console.log(`[cli-starts-api] ${line}`);
		}
		expect(failed).toEqual([]);
	} finally {
		for (const home of homes) rmSync(home, { recursive: true, force: true });
	}
});
