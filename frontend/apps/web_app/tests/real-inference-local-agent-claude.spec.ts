/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// playwright-account: required reason=real_ai_ci_account
// proof-audio: not_required reason=no audio in the coding flow
/**
 * The real Claude Code on a person's computer, asked from OpenMates: it builds a small to-do web app with
 * tests in an empty folder, asks before each file and command, changes it in the same chat, is stopped and
 * goes on. Passed only if the app starts, its own tests pass and it works in a browser. Real program, real
 * model, real relay and real sandbox; only the sign-in with a subscription is replaced by the job's test key,
 * outside of the product (helpers/local-agent-machine.ts).
 * Assertions: projects.local-agents.events, .resume, .approval, .commands, .folder, .model, .sign-in.
 *
 * Run alone: ci_coordinator.py submit --mode e2e --spec real-inference-local-agent-claude.spec.ts
 */
export {};

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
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

interface AgentEvent { seq: number; kind: string; text?: string; question?: string; action?: string; paths?: string[]; detail?: string; outcome?: string; model?: string; tool?: string; target?: string; state?: string }

// contract-test: direct surface=cli assertions=projects.local-agents.events,projects.local-agents.resume,projects.local-agents.approval,projects.local-agents.commands,projects.local-agents.folder,projects.local-agents.model
test('the real Claude Code builds, changes and continues a to-do app on a connected computer', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(3_000_000);
	requireRealInference('Claude Code on a connected computer', BASE_URL);
	skipWithoutCredentials(test, email, password, otpKey);
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'om-real-agent-')));
	const folder = join(scratch, 'To-do app');
	mkdirSync(folder);
	const machine = await prepareAgentMachine(scratch);
	const diff = await setupDifferential(page, testInfo, 'real-local-agent');
	const env = { ...rustEnv(diff.nativeHome, diff.apiUrl, BASE_URL), PATH: `${machine.bin}:${process.env.PATH}` };
	const log: AgentEvent[] = [];
	const report: Record<string, unknown> = {};
	let hostOutput = '';
	let host: ReturnType<typeof spawn> | undefined;
	let projectId = '';
	let run = '';

	const agent = async (action: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string; events: AgentEvent[] }> => {
		const result = await diff.native(['projects', 'agent', action, projectId, ...(run ? ['--run', run] : []), ...args, '--personal', '--json'], 900_000);
		const lines: any[] = result.stdout.split('\n').filter((line: string) => line.startsWith('{')).map((line: string) => JSON.parse(line));
		run ||= lines.find((line) => line.run)?.run ?? '';
		const events: AgentEvent[] = lines.filter((line) => line.seq);
		for (const event of events) if (!log.some((known) => known.seq === event.seq)) log.push(event);
		return { ...result, events };
	};
	/** Answers every question of the turn with yes, as long as it is about this folder. */
	const untilEnd = async (first: { events: AgentEvent[]; stdout: string; stderr: string }): Promise<AgentEvent> => {
		let shown = first;
		for (let i = 0; i < 80; i++) {
			const last = shown.events.at(-1);
			expect(last, shown.stdout.slice(-800) + shown.stderr.slice(-800)).toBeTruthy();
			if (last?.kind !== 'question') return last as AgentEvent;
			expect(['write', 'run']).toContain(last.action);
			expect(last.action === 'run' ? last.detail : last.paths?.join(), 'the question says what it is about').toBeTruthy();
			shown = await agent('answer', ['--question', last.question as string, '--allow', '--after', String(last.seq)]);
		}
		throw new Error('More than 80 questions in one turn');
	};
	const seconds = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
		const began = Date.now();
		const result = await work();
		report[name] = Math.round((Date.now() - began) / 100) / 10;
		return result;
	};
	const useApp = async (name: string, work: (app: Page) => Promise<void>): Promise<void> => {
		const tests = runItsTests(folder);
		expect(tests.code, tests.output).toBe(0);
		const app = await startApp(folder);
		const opened = await page.context().newPage();
		try {
			await opened.goto(app.url);
			await work(opened);
			await testInfo.attach(`app-${name}`, { body: await opened.screenshot({ fullPage: true }), contentType: 'image/png' });
		} finally {
			await opened.close();
			app.stop();
		}
	};

	try {
		host = spawn(diff.binary, ['remote-access', '--path', folder, '--personal', '--project', 'new', '--write-policy', 'apply_and_show', '--enable-agents', '--json'],
			{ env, stdio: ['ignore', 'pipe', 'pipe'] });
		host.stdout?.on('data', (chunk: Buffer) => (hostOutput += chunk.toString()));
		host.stderr?.on('data', (chunk: Buffer) => (hostOutput += chunk.toString()));
		await expect.poll(() => /"state":\s*"connected"/.test(hostOutput) || host?.exitCode !== null, { timeout: 90_000 }).toBe(true);
		const store = JSON.parse(readFileSync(join(env.OPENMATES_STATE_DIR, 'remote-sources.json'), 'utf8'));
		projectId = store.sources.find((source: any) => source.rootPath === folder).projectId;

		await test.step('builds the app, asking before each file and command', async () => {
			const end = await seconds('build s', async () => untilEnd(await agent('start', ['--agent', 'claude', '--message', 'Build me a small to-do web app with tests'])));
			expect(end, JSON.stringify(log.slice(-5))).toMatchObject({ kind: 'ended', outcome: 'completed' });
			report.files = filesOf(folder);
			expect(log.some((e) => e.kind === 'question' && e.action === 'write')).toBe(true);
			expect(log.some((e) => e.kind === 'question' && e.action === 'run'), 'it ran a command after a yes').toBe(true);
			expect(log.some((e) => e.kind === 'step' && e.tool === 'command' && e.state === 'completed'), 'a command succeeded').toBe(true);
			expect(log.filter((e) => e.kind === 'model').map((e) => e.model), 'the model it reports is the one that answered').toEqual([Object.keys(machine.calls.models).find((m) => m.startsWith(machine.model))]);
			await useApp('first', async (app) => {
				await addTodo(app, 'Water the tomatoes');
				await expect(app.getByText('Water the tomatoes')).toBeVisible();
			});
		});

		await test.step('changes it in the same chat', async () => {
			const before = filesOf(folder).map((file: string) => readFileSync(join(folder, file), 'utf8')).join();
			const end = await seconds('change s', async () => untilEnd(await agent('send', ['--message', 'Add a button "Clear done" that removes the finished to-dos, and test it too.'])));
			expect(end).toMatchObject({ kind: 'ended', outcome: 'completed' });
			expect(filesOf(folder).map((file: string) => readFileSync(join(folder, file), 'utf8')).join()).not.toBe(before);
			await useApp('changed', async (app) => {
				await addTodo(app, 'Buy seeds');
				await addTodo(app, 'Water the tomatoes');
				await app.getByRole('listitem').filter({ hasText: 'Buy seeds' }).getByRole('checkbox').check();
				await app.getByRole('button', { name: /clear done/i }).click();
				await expect(app.getByText('Buy seeds')).toHaveCount(0);
				await expect(app.getByText('Water the tomatoes')).toBeVisible();
			});
		});

		await test.step('stops and goes on', async () => {
			const stopping = agent('send', ['--message', 'Explain in detail, in at least 600 words, how the code works. Change nothing.']);
			await expect.poll(async () => (await agent('stop', [])).code, { timeout: 60_000, intervals: [6_000, 2_000] }).toBe(0);
			expect((await stopping).events.at(-1)).toMatchObject({ kind: 'ended', outcome: 'stopped' });
			const end = await untilEnd(await agent('send', ['--message', 'Go on, but in one sentence: what is the button called that I asked for?']));
			expect(end).toMatchObject({ kind: 'ended', outcome: 'completed' });
			const answer = log.filter((e) => e.kind === 'text').slice(-60).map((e) => e.text).join('');
			expect(answer, 'it remembers the chat').toMatch(/clear done/i);
		});

		expect(log.filter((e) => e.kind === 'text').map((e) => e.text).join(''), 'the data of a picture is never text').not.toContain('answer_picture');
		expect(existsSync(join(folder, '.git')), 'no new repository was left behind').toBe(false);
		expect(machine.calls.refused.filter((why: string) => !why.startsWith('GET ') && !why.startsWith('HEAD ')), 'only the test models were asked for').toEqual([]);
	} finally {
		if (host) await stopFixtureProcess(host as never);
		await machine.close();
		report.calls = machine.calls;
		report.questions = log.filter((e) => e.kind === 'question').length;
		const answers = log.filter((e) => e.kind === 'ended' && e.outcome === 'completed').length;
		report.pictures = `${log.filter((e) => e.kind === 'picture').length} of ${answers} finished answers`;
		report.commands = log.filter((e) => e.kind === 'question' && e.action === 'run').map((e) => e.detail);
		report.failedSteps = log.filter((e) => e.kind === 'step' && (e.state === 'failed' || e.state === 'declined'));
		writeFileSync(testInfo.outputPath('run.json'), JSON.stringify({ report, log }, null, 1));
		await testInfo.attach('real-agent-run.json', { path: testInfo.outputPath('run.json'), contentType: 'application/json' });
		await testInfo.attach('real-agent-host.txt', { body: hostOutput.slice(-20_000), contentType: 'text/plain' });
		if (projectId) await diff.native(['projects', 'delete', projectId, '--confirm', projectId, '--json']);
		rmSync(scratch, { recursive: true, force: true });
		await finishDifferential(diff);
	}
});
