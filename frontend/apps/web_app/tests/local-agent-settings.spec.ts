/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// proof-audio: not_required reason=settings are read and pressed only, no sound is played or recorded
/**
 * The AI page of Settings with the model for calls and the own subscription: nothing connected and the
 * command to copy, a connected computer with what it really reports, the choice of the model for calls
 * kept after a reload, and "Disconnect this computer", which ends remote access on that computer.
 * Real page, relay, server and CLI; the agent programs are the fake ones of the Rust crate.
 * Assertions: projects.local-agents.settings, .sign-in, .regular-chat.
 */
export {};
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { followSystemLook, setLook } from './helpers/agent-chat-web';
import { stopFixtureProcess } from './helpers/project-remote-fixture';
import { writeQuestion } from './helpers/timeline-chat';

const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { finishDifferential, setupDifferential } = require('./helpers/cli-native-differential');
const { rustEnv } = require('./helpers/rust-cli-terminal');

const { email, password, otpKey } = getTestAccount();
const FAKE_AGENTS = resolve(__dirname, '../../../../packages/openmates-rust/tests/fixtures/fake-agents');
const COMMAND = 'openmates remote-access --enable-agents';

// contract-test: direct surface=gui.web assertions=projects.local-agents.settings,projects.local-agents.sign-in,projects.local-agents.regular-chat
test('the AI page shows the model for calls and the own subscription, and disconnecting ends the access', async ({ page, context }: { page: Page; context: import('@playwright/test').BrowserContext }, testInfo: TestInfo) => {
	test.setTimeout(900_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'om-agent-settings-')));
	// A second attempt on the same account needs a Project name that is still free.
	const name = testInfo.retry ? 'balcony-website' : 'garden-website';
	const folder = join(scratch, name);
	mkdirSync(folder);
	writeFileSync(join(folder, 'index.html'), '<h1>Garden</h1>');
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	const diff = await setupDifferential(page, testInfo, 'agent-settings');
	const env = { ...rustEnv(diff.nativeHome, diff.apiUrl, process.env.PLAYWRIGHT_TEST_BASE_URL || ''), PATH: `${FAKE_AGENTS}:${process.env.PATH}` };
	page.setDefaultTimeout(60_000);
	const shoot = async (label: string): Promise<void> => {
		for (const [size, width, height] of [['phone', 393, 852], ['laptop', 1440, 900]] as const) {
			await page.setViewportSize({ width, height });
			for (const look of ['light', 'dark'] as const) {
				await setLook(page, look);
				await page.screenshot({ path: testInfo.outputPath(`${label}-${size}-${look}.png`) });
			}
		}
		await setLook(page, 'light');
		await page.setViewportSize({ width: 393, height: 852 });
	};
	const open = async (address: string): Promise<void> => {
		await page.goto(`/dev/timeline?day=day&view=settings&set=${address}`);
		await expect(page.getByTestId('tl-ready')).toBeVisible();
		await expect(page.locator(`[data-testid="tl-settings-page"][data-page="${address}"]`)).toBeVisible();
	};
	const back = (): Promise<void> => page.getByRole('button', { name: /^Back/ }).click();

	let output = '';
	let host: ChildProcess | null = null;
	try {
		await page.setViewportSize({ width: 393, height: 852 });
		await followSystemLook(page);
		await open('ai');
		const claude = page.getByTestId('tl-set-claude-code');
		await expect(claude).toContainText('Not connected');
		const codex = page.getByTestId('tl-set-codex');
		await expect(codex).toContainText('Coming');
		expect(await codex.evaluate((row) => row.tagName), 'nothing to press at Codex').toBe('DIV');
		await expect(page.getByTestId('tl-set-eu'), 'what was there before is still there').toBeVisible();
		await expect(page.getByTestId('tl-set-calls'), 'this server does not use the choice in calls').toHaveCount(0);
		await shoot('ai-nothing-connected');

		await claude.click();
		await expect(page.getByTestId('tl-set-connect-steps')).toContainText(COMMAND);
		await expect(page.getByTestId('tl-settings-page')).not.toContainText('Codex');
		await expect(page.locator('[data-testid="tl-settings-page"][data-page="ai/own-subscription"]')).toBeVisible();
		await expect(page.getByText('Your subscription', { exact: true })).toBeVisible();
		const command = page.getByTestId('tl-set-connect-copy').locator('code');
		expect(await command.evaluate((words) => getComputedStyle(words).backgroundColor), 'the command stands on the button itself').toBe('rgba(0, 0, 0, 0)');
		await shoot('steps');
		await page.getByTestId('tl-set-connect-copy').click();
		await expect(page.getByTestId('tl-set-connect-copy')).toHaveAttribute('aria-label', /^Copied/);
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(COMMAND);

		// The same command a person copies, with the answers a terminal would ask for. This folder is no Git repository.
		host = spawn(diff.binary, ['remote-access', '--personal', '--project', 'new', '--write-policy', 'always_ask', '--enable-agents', '--json'],
			{ env, cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] });
		const computer = host;
		computer.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
		computer.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
		await expect.poll(() => /"state":\s*"connected"/.test(output) || computer.exitCode !== null, { timeout: 90_000 }).toBe(true);
		expect(computer.exitCode, output.slice(-500)).toBeNull();

		// From here on the server's one answer about calls is changed, so that the choice is offered.
		await page.route('**/v1/apps/metadata', async (route) => {
			const answer = await route.fetch();
			await route.fulfill({ response: answer, json: { ...(await answer.json()), call_model_choice: true } });
		});
		await open('ai');
		await expect(claude).toContainText('Ready on ', { timeout: 60_000 });
		await expect(page.getByTestId('tl-set-calls')).toBeVisible();
		await shoot('ai');

		await page.getByTestId('tl-set-calls').click();
		const luna = page.getByTestId('tl-set-call-model-gpt-6-luna');
		const haiku = page.getByTestId('tl-set-call-model-claude-haiku-5-5');
		await expect(luna).toHaveAttribute('aria-pressed', 'true');
		await expect(luna).toContainText('1 credit per ');
		await shoot('calls');
		const saved = page.waitForResponse((response) => response.url().endsWith('/v1/settings/ai-model-defaults') && response.request().method() === 'POST');
		await haiku.click();
		expect((await saved).ok()).toBe(true);
		await expect(haiku).toHaveAttribute('aria-pressed', 'true');
		await open('ai/calls');
		await expect(haiku, 'the choice is kept').toHaveAttribute('aria-pressed', 'true');
		await luna.click();
		await expect(luna).toHaveAttribute('aria-pressed', 'true');
		await back();
		await expect(page.getByTestId('tl-set-calls')).toContainText('GPT-6 Luna');

		await expect(claude).toContainText('Ready on ', { timeout: 60_000 });
		await claude.click();
		await expect(page.getByTestId('tl-set-computer-connected')).toContainText('Connected');
		await expect(page.getByTestId('tl-set-computer-sign-in')).toContainText('Signed in there');
		await expect(page.getByTestId('tl-set-computer-folder')).toContainText(name);
		await expect(page.getByTestId('tl-set-computer-asks')).toContainText('Always on');
		await shoot('claude-code');

		await page.getByTestId('tl-set-computer-disconnect').click();
		await expect(page.getByTestId('tl-set-connect-steps')).toBeVisible();
		await expect.poll(() => computer.exitCode, { message: 'remote access on the computer ends', timeout: 120_000 }).not.toBeNull();
		expect(existsSync(join(folder, 'index.html')), 'the files stay').toBe(true);
		await open('ai');
		await expect(claude, 'also after a reload').toContainText('Not connected');

		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-ready')).toBeVisible();
		await writeQuestion(page, 'hello');
		await page.getByTestId('tl-model').click();
		await expect(page.getByTestId('tl-model-menu')).toBeVisible();
		await expect(page.getByTestId('tl-model-agent')).toHaveCount(0);
	} finally {
		if (host && host.exitCode === null) await stopFixtureProcess(host as never);
		writeFileSync(testInfo.outputPath('host.txt'), output.slice(-20_000));
		rmSync(scratch, { recursive: true, force: true });
		await finishDifferential(diff);
	}
});
