/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// playwright-account: required reason=real_ai_ci_account
// proof-audio: not_required reason=no audio in the coding flow
/**
 * The real Claude Code on a person's computer, used from the web page as a regular chat: it builds a small
 * to-do web app with tests in an empty folder, asks before each file and command, goes on after a reload in
 * the middle, changes the app in the same chat, is stopped and continues. Passed only if the app starts, its
 * own tests pass, it works in a browser, and the chat shows what the computer recorded. Only the sign-in with
 * a subscription is replaced by the job's test key, outside of the product (helpers/local-agent-machine.ts).
 * Assertions: projects.local-agents.regular-chat, .events, .resume, .approval, .commands, .folder, .model.
 *
 * Run alone: ci_coordinator.py submit --mode e2e --spec real-inference-local-agent-web.spec.ts
 *
 * Needs a run with `--data-layer rust`: the Rust data service stores the messages.
 */
export {};

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { agentAsks, agentPictures, allowUntilAnswered, sayToAgent, shownChat, startAgentChat, reloadAgentChat } from './helpers/agent-chat-web';
import { stopFixtureProcess } from './helpers/project-remote-fixture';

const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { finishDifferential, setupDifferential } = require('./helpers/cli-native-differential');
const { rustEnv } = require('./helpers/rust-cli-terminal');
const { prepareAgentMachine } = require('./helpers/local-agent-machine');
const { addTodo, filesOf, runItsTests, startApp } = require('./helpers/built-app');

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const { email, password, otpKey } = getTestAccount();
const TURN_MS = 900_000;
const BUILD = 'Build me a small to-do web app with tests';
// A wish that no first version fulfils by chance; "Clear done" was already there in an earlier run.
const CHANGE = 'Add a button "Sort A to Z" that sorts the to-dos by their words, and test it too.';
const EXPLAIN = 'Explain in detail, in at least 600 words, how the code works. Change nothing.';
const GO_ON = 'Go on, but in one sentence: what is the button called that I asked for?';

interface AgentEvent { seq: number; kind: string; text?: string; action?: string; detail?: string; outcome?: string; model?: string; state?: string }
const letters = (words: string): string => words.toLowerCase().replace(/[^a-z0-9]/g, '');

// contract-test: direct surface=gui.web assertions=projects.local-agents.regular-chat,projects.local-agents.events,projects.local-agents.resume,projects.local-agents.approval,projects.local-agents.commands,projects.local-agents.folder,projects.local-agents.model
test('the real Claude Code builds a to-do app in a regular chat on the web page', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(3_000_000);
	requireRealInference('Claude Code in a chat on the web page', BASE_URL);
	skipWithoutCredentials(test, email, password, otpKey);
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'om-real-agent-web-')));
	// A second attempt on the same account needs a Project name that is still free.
	const folder = join(scratch, testInfo.retry ? 'Errands app' : 'To-do app');
	mkdirSync(folder);
	const machine = await prepareAgentMachine(scratch);
	const diff = await setupDifferential(page, testInfo, 'real-agent-web');
	const env = { ...rustEnv(diff.nativeHome, diff.apiUrl, BASE_URL), PATH: `${machine.bin}:${process.env.PATH}` };
	const report: Record<string, unknown> = {};
	const shoot = async (name: string): Promise<void> => void (await page.screenshot({ path: testInfo.outputPath(`${name}.png`) }));
	let output = '';
	page.setDefaultTimeout(60_000); // A click that can never happen fails here instead of using up the run.
	const consoleLines: string[] = [];
	page.on('console', (message) => consoleLines.push(`${new Date().toISOString()} ${message.type()} ${message.text().slice(0, 400)}`));
	let recorded: AgentEvent[] = [];
	const host = spawn(diff.binary, ['remote-access', '--path', folder, '--personal', '--project', 'new', '--write-policy', 'apply_and_show', '--enable-agents', '--json'],
		{ env, stdio: ['ignore', 'pipe', 'pipe'] });
	host.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
	host.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));

	const reopen = (id: string): Promise<void> => reloadAgentChat(page, id);
	const useApp = async (name: string, work: (app: Page) => Promise<void>): Promise<void> => {
		const tests = runItsTests(folder);
		expect(tests.code, tests.output).toBe(0);
		const app = await startApp(folder);
		const opened = await page.context().newPage();
		try {
			await opened.goto(app.url);
			await work(opened);
			await opened.screenshot({ fullPage: true, path: testInfo.outputPath(`app-${name}.png`) });
		} finally {
			await opened.close();
			app.stop();
		}
	};

	try {
		await expect.poll(() => /"state":\s*"connected"/.test(output) || host.exitCode !== null, { timeout: 90_000 }).toBe(true);
		const store = JSON.parse(readFileSync(join(env.OPENMATES_STATE_DIR, 'remote-sources.json'), 'utf8'));
		const projectId: string = store.sources.find((source: { rootPath: string }) => source.rootPath === folder).projectId;
		await page.setViewportSize({ width: 1280, height: 860 });
		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

		const began = Date.now();
		const id = await startAgentChat(page, 'claude', BUILD, shoot);
		await test.step('builds the app, with a reload in the middle', async () => {
			await agentAsks(page, 300_000);
			report['first question s'] = (Date.now() - began) / 1000;
			await shoot('first-question');
			await reopen(id);
			await agentAsks(page, 60_000);
			await shoot('question-after-reload');
			const asked = await allowUntilAnswered(page, TURN_MS);
			report['build s'] = (Date.now() - began) / 1000;
			report.questions = asked;
			await shoot('built');
			await useApp('first', async (app) => {
				await addTodo(app, 'Water the tomatoes');
				await expect(app.getByText('Water the tomatoes')).toBeVisible();
			});
		});

		await test.step('changes it in the same chat', async () => {
			const before = filesOf(folder).map((file: string) => readFileSync(join(folder, file), 'utf8')).join();
			const since = Date.now();
			await sayToAgent(page, CHANGE);
			await allowUntilAnswered(page, TURN_MS);
			report['change s'] = (Date.now() - since) / 1000;
			expect(filesOf(folder).map((file: string) => readFileSync(join(folder, file), 'utf8')).join()).not.toBe(before);
			await shoot('changed');
			await useApp('changed', async (app) => {
				await addTodo(app, 'Water the tomatoes');
				await addTodo(app, 'Buy seeds');
				await app.getByRole('button', { name: /sort a to z/i }).click();
				await expect.poll(async () => {
					const words = (await app.getByRole('listitem').allInnerTexts()).join('\n');
					return words.includes('Buy seeds') && words.indexOf('Buy seeds') < words.indexOf('Water the tomatoes');
				}, { message: 'the to-dos are sorted' }).toBe(true);
			});
		});

		await test.step('stops and goes on', async () => {
			await sayToAgent(page, EXPLAIN);
			const since = Date.now();
			await expect(page.locator('[data-testid="tl-msg-assistant"][data-streaming="true"]').last()).not.toBeEmpty({ timeout: 120_000 });
			report['first words s'] = (Date.now() - since) / 1000;
			await page.getByTestId('tl-agent-stop').click();
			await expect(page.getByTestId('tl-agent-stop')).toHaveCount(0, { timeout: 60_000 });
			await shoot('stopped');
			await sayToAgent(page, GO_ON);
			await allowUntilAnswered(page, 300_000);
			await expect(page.getByTestId('tl-msg-assistant').last(), 'it remembers the chat').toContainText(/sort a to z/i);
		});

		await test.step('the chat shows what happened on the computer, also after a reload', async () => {
			const watched = await diff.native(['projects', 'agent', 'watch', projectId, '--run', id, '--personal', '--json'], 120_000);
			recorded = watched.stdout.split('\n').filter((line: string) => line.startsWith('{')).map((line: string) => JSON.parse(line)).filter((line: AgentEvent) => line.seq);
			await reopen(id);
			await expect(page.getByTestId('tl-msg-user')).toHaveCount(4, { timeout: 60_000 });
			const shown = await shownChat(page);
			report.shown = shown;
			// The page shows typographic quotes; the words are the same.
			expect(shown.questions.map(letters)).toEqual([BUILD, CHANGE, EXPLAIN, GO_ON].map(letters));
			expect(recorded.filter((event) => event.kind === 'user').map((event) => event.text)).toEqual([BUILD, CHANGE, EXPLAIN, GO_ON]);
			expect(recorded.filter((event) => event.kind === 'ended').map((event) => event.outcome)).toEqual(['completed', 'completed', 'stopped', 'completed']);
			const reported = recorded.find((event) => event.kind === 'model')?.model as string;
			expect(Object.keys(machine.calls.models), 'the reported model is the one that answered').toContain(reported);
			expect(shown.models.length).toBeGreaterThan(0);
			for (const name of shown.models) expect(name).toMatch(/^\S.* via Claude Code$/);
			// Every word of the last answer on the computer stands in the chat; the page adds only its formatting.
			const lastQuestion = recorded.map((event) => event.kind).lastIndexOf('user');
			const said = recorded.slice(lastQuestion).filter((event) => event.kind === 'text').map((event) => event.text).join('');
			expect(letters(shown.answers.at(-1) ?? '')).toContain(letters(said));
			expect(shown.answers.join(' '), 'the data of a picture is never text').not.toContain('answer_picture');
			expect(shown.steps.length, 'the steps are still told after a reload').toBeGreaterThan(0);
			for (const line of await page.getByTestId('tl-steps-line').all()) await line.click();
			expect((await agentPictures(page)).own, 'pictures the agent wrote are used').toBeGreaterThan(0);
			await shoot('whole-chat-after-reload');
			await page.getByTestId('tl-msg-assistant').first().scrollIntoViewIfNeeded();
			await shoot('first-answer-after-reload');
			await page.setViewportSize({ width: 390, height: 844 });
			await shoot('whole-chat-phone');
		});

		expect(existsSync(join(folder, '.git')), 'no new repository was left behind').toBe(false);
		expect(machine.calls.refused.filter((why: string) => !why.startsWith('GET ') && !why.startsWith('HEAD ')), 'only the test models were asked for').toEqual([]);
	} finally {
		report.pictures = await agentPictures(page).catch(() => 'page closed');
		await stopFixtureProcess(host as never);
		await machine.close();
		report.calls = machine.calls;
		writeFileSync(testInfo.outputPath('real-agent-web.json'), JSON.stringify({ report, recorded }, null, 1));
		writeFileSync(testInfo.outputPath('host.txt'), output.slice(-20_000));
		writeFileSync(testInfo.outputPath('browser-console.txt'), consoleLines.slice(-2_000).join('\n'));
		rmSync(scratch, { recursive: true, force: true });
		await finishDifferential(diff);
	}
});
