/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
/**
 * Claude Code and Codex on a paired computer, real stack, no AI inference and no
 * sign-in: the host runs the fake agent programs from the Rust crate's fixtures,
 * which speak the recorded protocol of the real ones.
 * Assertions: projects.local-agents.switch, .events, .resume, .approval, .commands, .folder,
 * .limits, .offline, .picture.
 *
 * One Rust CLI hosts a folder with --enable-agents; a second CLI process of the
 * same account starts, continues, answers and stops runs over the encrypted relay.
 * Not proven here: a real signed-in Claude Code or Codex.
 */
export {};
import type { TestInfo } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { finishDifferential, setupDifferential } = require('./helpers/cli-native-differential');
const { rustEnv } = require('./helpers/rust-cli-terminal');
const { stopFixtureProcess } = require('./helpers/project-remote-fixture');
const { installSandbox } = require('./helpers/local-agent-machine');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { email, password, otpKey } = getTestAccount();
const FAKE_AGENTS = path.resolve(__dirname, '../../../../packages/openmates-rust/tests/fixtures/fake-agents');

type Shown = { code: number; run: string; events: any[]; next: number; stdout: string; stderr: string };

test.describe('CLI native: agents on the own computer', () => {
	skipWithoutCredentials(test, email, password, otpKey);

	// contract-test: supporting surface=cli assertions=projects.local-agents.switch,projects.local-agents.events,projects.local-agents.resume,projects.local-agents.approval,projects.local-agents.commands,projects.local-agents.folder,projects.local-agents.picture,projects.local-agents.limits
	test('both agents stream, continue, ask, stop and report limits; off and offline are refused', async ({ page }: { page: any }, testInfo: TestInfo) => {
		test.setTimeout(900_000);
		installSandbox();
		const diff = await setupDifferential(page, testInfo, 'local-agents');
		const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'om-local-agents-')));
		fs.writeFileSync(path.join(folder, 'README.md'), '# Garden notes\n');
		const env = { ...rustEnv(diff.nativeHome, diff.apiUrl, process.env.PLAYWRIGHT_TEST_BASE_URL || ''), PATH: `${FAKE_AGENTS}:${process.env.PATH}` };
		let output = '';
		let host: any = null;
		let projectId = '';
		const timings: Record<string, number> = {};

		const startHost = async (flags: string[], project: string) => {
			output = '';
			host = spawn(diff.binary, ['remote-access', '--path', folder, '--personal', '--project', project, '--write-policy', 'apply_and_show', '--json', ...flags],
				{ env, stdio: ['ignore', 'pipe', 'pipe'] });
			host.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
			host.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
			await expect.poll(() => /"state":\s*"connected"/.test(output) || host.exitCode !== null, { timeout: 90_000 }).toBe(true);
			expect(host.exitCode, output.slice(-2000)).toBeNull();
		};
		const stopHost = async () => {
			if (host) await stopFixtureProcess(host);
		};
		const agent = async (action: string, args: string[], run = ''): Promise<Shown> => {
			const result = await diff.native(['projects', 'agent', action, projectId, ...(run ? ['--run', run] : []), ...args, '--personal', '--json'], 120_000);
			const lines = result.stdout.split('\n').filter(Boolean).flatMap((line: string) => {
				try {
					return [JSON.parse(line)];
				} catch {
					return [];
				}
			});
			const events = lines.filter((line: any) => line.seq);
			return { ...result, run: run || lines.find((line: any) => line.run)?.run, events, next: events.at(-1)?.seq ?? 0 };
		};
		const text = (shown: Shown) => shown.events.filter((e) => e.kind === 'text').map((e) => e.text).join('');
		const last = (shown: Shown) => shown.events.at(-1);

		try {
			// Without the host's switch the computer refuses, and no program starts.
			await startHost([], 'new');
			const store = JSON.parse(fs.readFileSync(path.join(env.OPENMATES_STATE_DIR, 'remote-sources.json'), 'utf8'));
			projectId = store.sources.find((source: any) => source.rootPath === folder).projectId;
			const off = await agent('start', ['--agent', 'claude', '--message', 'hi']);
			expect(off.code).not.toBe(0);
			expect(off.stdout + off.stderr).toMatch(/source_capability_denied|agents_not_enabled/);
			expect(off.events).toHaveLength(0);
			await stopHost();

			await startHost(['--enable-agents'], projectId);
			for (const kind of ['claude', 'codex']) {
				const began = Date.now();
				const first = await agent('start', ['--agent', kind, '--message', 'hi there']);
				timings[`${kind} whole first answer ms`] = Date.now() - began;
				expect(first.code, first.stderr + first.stdout).toBe(0);
				expect(text(first)).toContain('Hello from your own computer');
				expect(first.events.filter((e) => e.kind === 'text').length, 'the answer arrives in pieces').toBeGreaterThan(1);
				expect(last(first)).toMatchObject({ kind: 'ended', outcome: 'completed' });

				const second = await agent('send', ['--message', 'and again'], first.run);
				expect(second.code, second.stderr).toBe(0);
				const all = await agent('watch', [], first.run);
				expect(all.events.filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['hi there', 'and again']);
				expect(text(all), 'the same session goes on').toContain('Turn 2');

				// Refusing leaves the folder unchanged; allowing writes exactly there.
				for (const allow of [false, true]) {
					const asked = await agent('send', ['--message', 'write a file', '--after', String(all.next)], first.run);
					const question = last(asked);
					expect(question, asked.stdout + asked.stderr).toMatchObject({ kind: 'question' });
					expect(fs.existsSync(path.join(folder, 'hello.txt'))).toBe(false);
					const answered = await agent('answer', ['--question', question.question, allow ? '--allow' : '--decline', '--after', String(asked.next)], first.run);
					expect(last(answered), answered.stdout + answered.stderr).toMatchObject({ kind: 'ended', outcome: 'completed' });
					expect(fs.existsSync(path.join(folder, 'hello.txt'))).toBe(allow);
				}
				fs.rmSync(path.join(folder, 'hello.txt'));

				// Claude Code has no shell of its own here: the computer runs one allowed command in its sandbox.
				const built = path.join(folder, 'out.txt');
				for (const allow of kind === 'claude' ? [false, true] : []) {
					const asked = await agent('send', ['--message', 'command please'], first.run);
					const question = last(asked);
					expect(question, asked.stdout + asked.stderr).toMatchObject({ kind: 'question', action: 'run', detail: 'echo built > out.txt' });
					expect(fs.existsSync(built), 'nothing runs before the yes').toBe(false);
					const answered = await agent('answer', ['--question', question.question, allow ? '--allow' : '--decline', '--after', String(asked.next)], first.run);
					expect(last(answered), answered.stdout + answered.stderr).toMatchObject({ kind: 'ended', outcome: 'completed' });
					expect(fs.existsSync(built)).toBe(allow);
				}
				fs.rmSync(built, { force: true });

				const outside = await agent('send', ['--message', 'outside please'], first.run);
				expect(outside.events.some((e) => e.kind === 'question'), 'outside the folder is never offered').toBe(false);

				if (kind === 'claude') {
					// The picture's data comes as one event of its own, never as text of the answer.
					const drawn = await agent('send', ['--message', 'picture please'], first.run);
					expect(text(drawn).trim()).toBe('The capital is Canberra.');
					expect(drawn.events.filter((e) => e.kind === 'picture')).toMatchObject([{ data: { answer: 'Canberra' } }]);
				}

				// A second command of the same sign-in works while the first one still follows the run.
				const slow = agent('send', ['--message', 'slow please'], first.run);
				let refused = '';
				await expect.poll(async () => {
					const stopped = await agent('stop', [], first.run);
					refused = stopped.code ? stopped.stderr + stopped.stdout : '';
					return refused;
				}, { timeout: 60_000 }).toBe('');
				expect(last(await slow)).toMatchObject({ kind: 'ended', outcome: 'stopped' });

				const limit = await agent('send', ['--message', 'limit please'], first.run);
				expect(last(limit)).toMatchObject({ kind: 'ended', outcome: 'usage_limit' });
				expect(limit.code).toBe(1);
			}
			expect(fs.existsSync('/tmp/openmates-fake-outside.txt')).toBe(false);

			await stopHost();
			const offline = await agent('start', ['--agent', 'claude', '--message', 'hi']);
			expect(offline.code).not.toBe(0);
			expect(offline.stdout + offline.stderr).toContain('source_offline');
		} finally {
			await stopHost();
			await testInfo.attach('local-agents-host-output', { body: output.slice(-20_000), contentType: 'text/plain' });
			await testInfo.attach('local-agents-timings', { body: JSON.stringify(timings, null, 2), contentType: 'application/json' });
			if (projectId) await diff.native(['projects', 'delete', projectId, '--confirm', projectId, '--json']);
			fs.rmSync(folder, { recursive: true, force: true });
			await finishDifferential(diff);
		}
	});
});
