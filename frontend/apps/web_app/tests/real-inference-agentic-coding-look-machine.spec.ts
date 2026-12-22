/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// playwright-account: required reason=real_ai_ci_account
// proof-audio: not_required reason=no audio in the coding flow
export {};

/**
 * How agentic coding looks in a chat for a machine-folder Project, with real inference in the
 * `real_inference` CI group: the job's own stack and the complex test model on its own host (no OpenRouter).
 *
 * The runner plays the user's machine: a folder holding a small workout web app is connected with
 * `openmates remote-access` (CLI paired to the browser's account) as a new Read & Write Project.
 * A fresh chat then sends a request that does not name the Project. The edit turn and its
 * assertions are the cloud spec's (helpers/agentic-coding-look.ts): Project focus activation,
 * live code cards in one row, diff cards of the real file, the folder card above 5 files, no
 * Project file tool entries, fullscreen with "Open in Project", and the final Project link.
 * Commands the turn runs on the machine are approved in the chat like the user would. They run in
 * the host's command sandbox (Seatbelt on a Mac; the AppArmor-confined bubblewrap launcher on this
 * Linux runner, installed first like a Linux user would).
 * The Project, its chats and the folder are removed at the end.
 *
 * Run: ci_coordinator.py submit --mode e2e --spec real-inference-agentic-coding-look-machine.spec.ts
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Page, TestInfo } from '@playwright/test';
import { LookRun } from './helpers/agentic-coding-look';
import { stopFixtureProcess } from './helpers/project-remote-fixture';

const { test, expect } = require('./helpers/cookie-audit');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { naturalProjectName } = require('./helpers/project-names');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { cliSpawnArgs } = require('./helpers/cli-test-helpers');
const { createWorkflowCliHome, removeWorkflowCliHome, loginWorkflowCliViaPair, runWorkflowCliJson, workflowApiUrl,
	workflowCliEnv } = require('./helpers/workflow-cli-e2e-helpers');

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL;

/** The user's existing app on their machine: what the cloud spec's setup turn writes. */
const WORKOUT_APP: Record<string, string> = {
	'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Workout log</title>
  <link rel="stylesheet" href="src/styles.css">
</head>
<body>
  <h1>Workout log</h1>
  <form id="workout-form">
    <input name="activity" placeholder="Activity" required>
    <input name="minutes" type="number" min="1" placeholder="Minutes" required>
    <button type="submit">Add</button>
  </form>
  <p>Total: <span id="total">0</span> minutes</p>
  <ul id="workouts"></ul>
  <script type="module" src="src/app.js"></script>
</body>
</html>
`,
	'src/workouts.js': `export function createWorkout(activity, minutes, date = new Date()) {
  const name = String(activity).trim();
  const value = Number(minutes);
  if (!name) throw new Error('Activity is required');
  if (!Number.isFinite(value) || value <= 0) throw new Error('Minutes must be positive');
  return { activity: name, minutes: value, date: date.toISOString() };
}

export function addWorkout(workouts, workout) {
  return [...workouts, workout];
}

export function totalMinutes(workouts) {
  return workouts.reduce((sum, workout) => sum + workout.minutes, 0);
}
`,
	'src/app.js': `import { addWorkout, createWorkout, totalMinutes } from './workouts.js';

const KEY = 'workouts';
let workouts = JSON.parse(localStorage.getItem(KEY) ?? '[]');
const list = document.getElementById('workouts');
const total = document.getElementById('total');

function render() {
  list.replaceChildren(...workouts.map((workout) => {
    const item = document.createElement('li');
    item.textContent = \`\${workout.activity}: \${workout.minutes} min\`;
    return item;
  }));
  total.textContent = String(totalMinutes(workouts));
}

document.getElementById('workout-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  workouts = addWorkout(workouts, createWorkout(form.get('activity'), form.get('minutes')));
  localStorage.setItem(KEY, JSON.stringify(workouts));
  event.target.reset();
  render();
});

render();
`,
	'src/styles.css': `body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; }
form { display: flex; gap: 0.5rem; }
li { padding: 0.25rem 0; }
`,
	'test/workouts.test.js': `import { test as check } from 'node:test';
import assert from 'node:assert/strict';
import { addWorkout, createWorkout, totalMinutes } from '../src/workouts.js';

check('adds workouts without changing the old list', () => {
  const first = [];
  const next = addWorkout(first, createWorkout('Run', 30));
  assert.equal(first.length, 0);
  assert.equal(next.length, 1);
});

check('totals the minutes', () => {
  const workouts = [createWorkout('Run', 30), createWorkout('Swim', 20)];
  assert.equal(totalMinutes(workouts), 50);
});

check('refuses an empty activity', () => {
  assert.throws(() => createWorkout(' ', 10));
});
`,
	'package.json': `{ "name": "workout-log", "private": true, "type": "module", "scripts": { "test": "node --test" } }
`,
	'README.md': `# Workout log

Log a workout (activity and minutes) and see the total. Plain JavaScript, no build step.

Open \`index.html\` through a local server (for example \`npx serve .\`). Run the tests with \`npm test\`.
`,
};

/** The confined launcher both CLIs prefer (scripts/setup_remote_command_apparmor.py). */
const CONFINED_BWRAP = '/usr/libexec/openmates-bwrap';
const REPOSITORY_ROOT = resolve(__dirname, '../../../..');

/**
 * A user's machine runs the assistant's commands in a sandbox; without one the host does not offer
 * commands and the assistant cannot run the tests it wrote. The disposable CI runner is set up like a
 * Linux user's machine: bubblewrap plus the OpenMates AppArmor launcher from the repository's own
 * installer. The CLI then probes it itself before it offers commands.
 */
function ensureCommandSandbox(): void {
	if (process.platform !== 'linux') return;
	if (!existsSync('/usr/bin/bwrap')) {
		execFileSync('sudo', ['-n', 'apt-get', 'update', '-qq'], { stdio: 'inherit', timeout: 180_000 });
		execFileSync('sudo', ['-n', 'apt-get', 'install', '-y', '-qq', 'bubblewrap'], { stdio: 'inherit', timeout: 180_000 });
	}
	const user = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
	execFileSync('sudo', ['-n', 'python3', '-I', join(REPOSITORY_ROOT, 'scripts/setup_remote_command_apparmor.py'), '--user', user],
		{ stdio: 'inherit', timeout: 180_000 });
	expect(existsSync(CONFINED_BWRAP), 'the confined command launcher is installed').toBe(true);
}

/** Connects the folder as a new Project and resolves once the CLI reports the connection. */
async function connectMachine(apiUrl: string, cliHome: string, folder: string) {
	const [command, args] = cliSpawnArgs(['remote-access', '--path', folder, '--project', 'new', '--personal',
		'--write-policy', 'apply_and_show']);
	const host = spawn(command, args, { env: workflowCliEnv(apiUrl, cliHome), stdio: ['ignore', 'pipe', 'pipe'] });
	const errors: string[] = [];
	host.stderr?.on('data', (chunk: Buffer) => errors.push(chunk.toString()));
	const output = createInterface({ input: host.stdout! });
	try {
		await new Promise<void>((ready, reject) => {
			const timer = setTimeout(() => reject(new Error(`The machine folder did not connect: ${errors.join('').slice(-600)}`)), 90_000);
			host.once('error', (error) => { clearTimeout(timer); reject(error); });
			host.once('exit', (code) => { clearTimeout(timer); reject(new Error(`remote-access exited (${code}): ${errors.join('').slice(-600)}`)); });
			output.on('line', (line) => {
				if (line.trim() !== 'Remote access connected.') return;
				clearTimeout(timer);
				ready();
			});
		});
	} catch (error) {
		await stopFixtureProcess(host);
		throw error;
	} finally {
		output.close();
		host.stdout?.resume();
	}
	return host;
}

// contract-test: direct surface=gui.web assertions=projects.agentic.files-as-code-embeds,projects.agentic.folder-card,projects.agentic.card-opens-project-file,projects.agentic.focus-visible-and-project-link
test('agentic coding in a machine-folder Project: live code cards in one row, diff cards, folder card, fullscreen, Project link', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(1_800_000);
	requireRealInference('Agentic coding look on a machine folder', BASE_URL);
	const account = getTestAccount();
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	const apiUrl = workflowApiUrl();
	const cliHome = createWorkflowCliHome('agentic-coding-look-machine');
	const projectName = naturalProjectName('Workout log');
	const scratch = mkdtempSync(join(tmpdir(), 'openmates-look-machine-'));
	const folder = join(scratch, projectName);
	const run = new LookRun(page, testInfo);
	let host: ReturnType<typeof spawn> | undefined;
	let projectId = '';
	await run.install();

	try {
		for (const [path, content] of Object.entries(WORKOUT_APP)) {
			mkdirSync(dirname(join(folder, path)), { recursive: true });
			writeFileSync(join(folder, path), content);
		}
		// Pairing the CLI also signs this browser in.
		await loginWorkflowCliViaPair(page, apiUrl, cliHome, 'AGENTIC_CODING_LOOK_MACHINE');
		ensureCommandSandbox();
		host = await connectMachine(apiUrl, cliHome, folder);
		const listed = await runWorkflowCliJson(apiUrl, cliHome, ['projects', 'list', '--personal'], 'list Projects');
		const projects: { project_id: string; name: string }[] = Array.isArray(listed) ? listed : listed.projects;
		projectId = projects.find((project) => project.name === projectName)?.project_id ?? '';
		expect(projectId, 'the connected folder is a Project').toMatch(/^[a-f0-9-]{36}$/);

		await page.goto(`/projects/${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
		await run.describeProject();
		await run.editWithoutNamingProject(apiUrl, projectId, projectName);
		// The turn checked its change by running the tests on the machine, approved in the chat.
		expect(run.approvedCommands, 'the assistant ran a command on the machine').toBeGreaterThan(0);
		// The edit really reached the machine folder.
		expect(readFileSync(join(folder, 'README.md'), 'utf8'), 'the README on the machine mentions the new page')
			.not.toBe(WORKOUT_APP['README.md']);
	} finally {
		await run.deleteChats();
		if (host) await stopFixtureProcess(host);
		if (projectId) {
			await runWorkflowCliJson(apiUrl, cliHome, ['projects', 'delete', projectId, '--confirm', projectId],
				'delete the disposable Project').catch(() => undefined);
		}
		removeWorkflowCliHome(cliHome);
		rmSync(scratch, { recursive: true, force: true });
	}
});
