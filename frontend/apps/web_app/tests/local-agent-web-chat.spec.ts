/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// proof-audio: not_required reason=typed and tapped questions only, no sound is played or recorded
/**
 * A chat on the web page answered by an agent on a connected computer, as a regular chat: chosen in the
 * model list, answered in bubbles with step lines and the reported model, its permission question answered
 * with a press, the same after a reload and stopped. At a used-up plan the computer goes on by itself or
 * OpenMates takes over; a message for a computer that is away waits, also over a reload, and is then sent.
 * Real page, relay, server and CLI; the agent programs are the fake ones of the Rust crate.
 * Assertions: projects.local-agents.regular-chat, .events, .approval, .resume, .limits, .model.
 *
 * Needs a run with `--data-layer rust`: the Rust data service stores the messages.
 */
export {};
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { agentAsks, agentPictures, allowUntilAnswered, answerAgent, followSystemLook, sayToAgent, setLook, shownChat, startAgentChat, reloadAgentChat } from './helpers/agent-chat-web';
import { stopFixtureProcess } from './helpers/project-remote-fixture';
import { backToTimeline, cardOf, openConversation, writeQuestion } from './helpers/timeline-chat';

const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { finishDifferential, setupDifferential } = require('./helpers/cli-native-differential');
const { rustEnv } = require('./helpers/rust-cli-terminal');
const { installSandbox } = require('./helpers/local-agent-machine');

const { email, password, otpKey } = getTestAccount();
const FAKE_AGENTS = resolve(__dirname, '../../../../packages/openmates-rust/tests/fixtures/fake-agents');

// contract-test: direct surface=gui.web assertions=projects.local-agents.regular-chat,projects.local-agents.events,projects.local-agents.approval,projects.local-agents.resume,projects.local-agents.limits,projects.local-agents.model
test('an agent on the own computer answers a regular chat on the web page', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(900_000);
	skipWithoutCredentials(test, email, password, otpKey);
	installSandbox();
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'om-agent-web-')));
	// A second attempt on the same account needs a Project name that is still free.
	const folder = join(scratch, testInfo.retry ? 'balcony-website' : 'garden-website');
	mkdirSync(folder);
	const diff = await setupDifferential(page, testInfo, 'agent-web');
	const env = { ...rustEnv(diff.nativeHome, diff.apiUrl, process.env.PLAYWRIGHT_TEST_BASE_URL || ''), PATH: `${FAKE_AGENTS}:${process.env.PATH}` };
	// Phone and laptop, light and dark: the same chat in the sizes people use.
	const shoot = async (name: string): Promise<void> => {
		for (const [size, width, height] of [['phone', 390, 844], ['laptop', 1440, 900]] as const) {
			await page.setViewportSize({ width, height });
			for (const colorScheme of ['light', 'dark'] as const) {
				await setLook(page, colorScheme);
				await page.screenshot({ path: testInfo.outputPath(`${name}-${size}-${colorScheme}.png`) });
			}
		}
		await setLook(page, 'light');
		await page.setViewportSize({ width: 390, height: 844 });
	};
	let output = '';
	page.setDefaultTimeout(60_000); // A click that can never happen fails here instead of using up the run.
	const consoleLines: string[] = [];
	page.on('console', (message) => consoleLines.push(`${new Date().toISOString()} ${message.type()} ${message.text().slice(0, 400)}`));
	const connect = async (project: string): Promise<ChildProcess> => {
		const from = output.length;
		const started = spawn(diff.binary, ['remote-access', '--path', folder, '--personal', '--project', project, '--write-policy', 'apply_and_show', '--enable-agents', '--json'],
			{ env, stdio: ['ignore', 'pipe', 'pipe'] });
		started.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
		started.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
		await expect.poll(() => /"state":\s*"connected"/.test(output.slice(from)) || started.exitCode !== null, { timeout: 90_000 }).toBe(true);
		return started;
	};
	let host: ChildProcess | null = null;
	try {
		host = await connect('new');
		const store = JSON.parse(readFileSync(join(env.OPENMATES_STATE_DIR, 'remote-sources.json'), 'utf8'));
		const projectId: string = store.sources.find((source: { rootPath: string }) => source.rootPath === folder).projectId;
		await page.setViewportSize({ width: 390, height: 844 });
		await followSystemLook(page);
		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

		const id = await startAgentChat(page, 'claude', 'hi there', shoot);
		await allowUntilAnswered(page, 120_000);
		await expect(page.getByTestId('tl-msg-assistant').last()).toContainText('Hello from your own computer');
		await expect(page.getByTestId('tl-msg-model').last()).toHaveText('fake-model-1 via Claude Code');
		await shoot('first-answer');

		await sayToAgent(page, 'picture please');
		await allowUntilAnswered(page, 60_000);
		await expect(page.getByTestId('tl-msg-assistant').last()).not.toContainText('answer_picture');
		// The picture is for the card, so it is made once the card is on the screen.
		await backToTimeline(page);
		await expect.poll(() => agentPictures(page), { message: 'the picture the agent wrote is used', timeout: 60_000 }).toEqual({ own: 1, service: 0 });
		await expect(cardOf(page, id)).toContainText('Canberra', { timeout: 30_000 });
		await shoot('card-with-picture');
		await openConversation(page, id);
		await expect(page.getByTestId('tl-chat-picture'), 'it stands above its answer').toHaveAttribute('data-made', 'drawn', { timeout: 60_000 });
		await expect(page.getByTestId('tl-chat-picture')).toContainText('Canberra');
		await shoot('picture');

		await sayToAgent(page, 'write a file');
		const wanted = await agentAsks(page);
		expect(wanted).toContain('hello.txt');
		expect(wanted).toContain(`Only inside the folder ${testInfo.retry ? 'balcony-website' : 'garden-website'}.`);
		await expect(page.getByTestId('tl-answer-bubble').last().locator('.place'), 'no empty place above the steps').toHaveCount(0);
		await shoot('asks-to-write');
		await reloadAgentChat(page, id);
		expect(await agentAsks(page), 'the question is still there after a reload').toContain('hello.txt');
		expect(existsSync(join(folder, 'hello.txt')), 'nothing is written before the yes').toBe(false);
		await answerAgent(page, true);
		await allowUntilAnswered(page, 60_000);
		expect(existsSync(join(folder, 'hello.txt'))).toBe(true);

		await sayToAgent(page, 'command please');
		const command = await agentAsks(page);
		expect(command).toMatch(/^Run this on your .+\?/);
		expect(command).toContain('echo built > out.txt');
		await shoot('asks-to-run');
		await answerAgent(page, false);
		await allowUntilAnswered(page, 60_000);
		expect(existsSync(join(folder, 'out.txt')), 'a no runs nothing').toBe(false);

		await sayToAgent(page, 'slow please');
		await page.getByTestId('tl-agent-stop').click({ timeout: 60_000 });
		await expect(page.getByTestId('tl-agent-stop')).toHaveCount(0, { timeout: 60_000 });

		const before = await shownChat(page);
		expect(before.questions).toEqual(['hi there', 'picture please', 'write a file', 'command please', 'slow please']);
		expect(before.steps.length, 'the steps of the agent are told').toBeGreaterThan(0);
		await reloadAgentChat(page, id);
		await expect.poll(() => shownChat(page), { message: 'the same chat after a reload', timeout: 60_000 }).toEqual(before);

		await sayToAgent(page, 'short-limit please');
		await expect(page.getByTestId('tl-agent-limit')).toHaveText(/^Your Claude plan is used up until .+\. So far nothing was changed\.$/, { timeout: 60_000 });
		await shoot('limit');
		await page.getByTestId('tl-agent-go-on').click();
		await expect(page.getByTestId('tl-agent-go-on'), 'the appointment is made').toHaveAttribute('aria-pressed', 'true');
		const answers = await page.getByTestId('tl-msg-assistant').count();
		await expect(page.getByTestId('tl-msg-assistant'), 'the computer goes on by itself').toHaveCount(answers + 1, { timeout: 120_000 });
		await expect(page.getByTestId('tl-agent-limit')).toHaveCount(0);

		expect(output, 'titles, drafts and messages of the account never cut the connection').not.toContain('reconnecting');
		await stopFixtureProcess(host as never);
		await (await writeQuestion(page, 'are you back')).click();
		await expect(page.getByTestId('tl-msg-waiting')).toContainText('are you back', { timeout: 90_000 });
		await expect(page.getByTestId('tl-agent-notice')).toContainText('is not reachable. This starts as soon as it is back.');
		await shoot('computer-away');
		await reloadAgentChat(page, id);
		await expect(page.getByTestId('tl-msg-waiting'), 'it still waits after a reload').toContainText('are you back', { timeout: 60_000 });
		host = await connect(projectId);
		await expect(page.getByTestId('tl-msg-waiting'), 'it is sent when the computer is back').toHaveCount(0, { timeout: 120_000 });
		await expect(page.getByTestId('tl-msg-user').last()).toContainText('are you back', { timeout: 60_000 });
		await allowUntilAnswered(page, 60_000);
		await expect(page.getByTestId('tl-msg-assistant').last(), 'the same session goes on').toContainText('continued: yes');
		await shoot('computer-back');

		await sayToAgent(page, 'limit please');
		await expect(page.getByTestId('tl-agent-hand-over')).toBeVisible({ timeout: 60_000 });
		const asked = await page.getByTestId('tl-msg-user').count();
		await page.getByTestId('tl-agent-hand-over').click();
		// This stack has no AI model, so the page refuses to send. real-inference-local-agent-hand-over.spec.ts proves the way that works.
		await expect(page.getByText('Server setup incomplete').first()).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-agent-limit'), 'nothing is lost: both ways to go on are still offered').toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-agent-hand-over')).toBeEnabled();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(asked);
		await shoot('hand-over-refused');
		await reloadAgentChat(page, id);
		await expect(page.getByTestId('tl-agent-limit'), 'also after a reload').toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(asked);
	} finally {
		if (host) await stopFixtureProcess(host as never);
		writeFileSync(testInfo.outputPath('host.txt'), output.slice(-20_000));
		writeFileSync(testInfo.outputPath('browser-console.txt'), consoleLines.slice(-2_000).join('\n'));
		rmSync(scratch, { recursive: true, force: true });
		await finishDifferential(diff);
	}
});
