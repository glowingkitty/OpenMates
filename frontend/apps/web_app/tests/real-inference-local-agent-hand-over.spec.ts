/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// playwright-account: required reason=real_ai_ci_account
// proof-audio: not_required reason=one typed question and one tap, no sound is played or recorded
/**
 * "Let OpenMates do it": the plan of the agent on the person's computer is used up, and a real OpenMates
 * model answers the same question in the same chat. The agent is the fake one of the Rust crate, because
 * only it can reach a limit on purpose; the model that takes over is real.
 * Assertions: projects.local-agents.limits, .regular-chat.
 *
 * Needs a run with `--data-layer rust`: the Rust data service stores the messages.
 */
export {};
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { reloadAgentChat, startAgentChat } from './helpers/agent-chat-web';
import { stopFixtureProcess } from './helpers/project-remote-fixture';

const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');
const { finishDifferential, setupDifferential } = require('./helpers/cli-native-differential');
const { rustEnv } = require('./helpers/rust-cli-terminal');
const { installSandbox } = require('./helpers/local-agent-machine');

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const { email, password, otpKey } = getTestAccount();
const MODEL = realInferenceModel('simple');
const FAKE_AGENTS = resolve(__dirname, '../../../../packages/openmates-rust/tests/fixtures/fake-agents');
// "limit" makes the fake agent report a used-up plan; the mention names the test model for the hand-over.
// The picture of the answer is the one of a web page here, so the question asks for a search.
const QUESTION = `Search the web: what is the speed limit in German towns, in km/h? Answer in one short sentence. @ai-model:${MODEL.query}:${MODEL.provider}`;

// contract-test: direct surface=gui.web assertions=projects.local-agents.limits,projects.local-agents.regular-chat
test('OpenMates takes over a chat when the own plan is used up', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(900_000);
	requireRealInference('OpenMates takes over from an agent on the own computer', BASE_URL);
	skipWithoutCredentials(test, email, password, otpKey);
	installSandbox();
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'om-hand-over-')));
	const folder = join(scratch, testInfo.retry ? 'balcony-website' : 'garden-website');
	mkdirSync(folder);
	const diff = await setupDifferential(page, testInfo, 'agent-hand-over');
	page.setDefaultTimeout(60_000);
	const consoleLines: string[] = [];
	page.on('console', (message) => consoleLines.push(`${new Date().toISOString()} ${message.type()} ${message.text().slice(0, 400)}`));
	let output = '';
	const host = spawn(diff.binary, ['remote-access', '--path', folder, '--personal', '--project', 'new', '--write-policy', 'apply_and_show', '--enable-agents', '--json'],
		{ env: { ...rustEnv(diff.nativeHome, diff.apiUrl, BASE_URL), PATH: `${FAKE_AGENTS}:${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] });
	host.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
	host.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
	const shoot = async (name: string): Promise<void> => void (await page.screenshot({ path: testInfo.outputPath(`${name}.png`) }));
	try {
		await expect.poll(() => /"state":\s*"connected"/.test(output) || host.exitCode !== null, { timeout: 90_000 }).toBe(true);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		const id = await startAgentChat(page, 'claude', QUESTION);
		await expect(page.getByTestId('tl-agent-limit')).toBeVisible({ timeout: 120_000 });
		await expect(page.getByTestId('tl-agent-bubble')).toContainText('via Claude Code');
		await shoot('limit');
		await page.getByTestId('tl-agent-hand-over').click();
		await expect(page.getByTestId('tl-agent-limit')).toHaveCount(0, { timeout: 60_000 });
		const answer = page.getByTestId('tl-msg-assistant').last();
		await expect(answer, 'the OpenMates model answers the question').toContainText('50', { timeout: 240_000 });
		await expect(page.getByTestId('tl-msg-model').last()).toContainText(MODEL.displayName);
		await expect(page.getByTestId('tl-msg-model').last()).not.toContainText('via');
		await expect(page.getByTestId('tl-msg-user'), 'the question stands there once').toHaveCount(1);
		// Only this name counts: the card's own picture lies hidden under an empty place.
		await expect(page.getByTestId('tl-chat-picture'), 'its picture is there, not an empty place').toHaveAttribute('data-made', /.+/, { timeout: 90_000 });
		await shoot('handed-over');
		await reloadAgentChat(page, id);
		await expect(page.getByTestId('tl-msg-assistant').last()).toContainText('50', { timeout: 60_000 });
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(1);
		await expect(page.getByTestId('tl-chat-picture'), 'its picture is there again').toHaveAttribute('data-made', /.+/, { timeout: 90_000 });
		await expect(page.getByTestId('tl-steps-line').last(), 'its steps are told again').not.toHaveText('', { timeout: 60_000 });
		await expect(page.getByTestId('tl-chat-working'), 'the answered question is not sent again').toHaveCount(0);
		await expect(page.getByTestId('notification')).toHaveCount(0);
		await shoot('after-reload');
	} finally {
		await stopFixtureProcess(host as never);
		writeFileSync(testInfo.outputPath('host.txt'), output.slice(-20_000));
		writeFileSync(testInfo.outputPath('browser-console.txt'), consoleLines.slice(-2_000).join('\n'));
		rmSync(scratch, { recursive: true, force: true });
		await finishDifferential(diff);
	}
});
