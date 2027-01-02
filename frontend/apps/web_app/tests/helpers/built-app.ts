/**
 * Uses a small web app that an agent built in a folder, like the person who asked for it: runs its own
 * tests, starts it the way it says (`npm start`, else any file server) and works with it in the browser.
 */
export {};

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, relative } from 'node:path';
import type { Page } from '@playwright/test';

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const SKIPPED = new Set(['node_modules', '.git']);

/** Every file of the folder, as the person sees it. */
function filesOf(folder: string, from = folder): string[] {
	return readdirSync(from).filter((name) => !SKIPPED.has(name)).flatMap((name) => {
		const path = join(from, name);
		return statSync(path).isDirectory() ? filesOf(folder, path) : [relative(folder, path)];
	}).sort();
}

const scriptsOf = (folder: string): Record<string, string> =>
	existsSync(join(folder, 'package.json')) ? (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).scripts ?? {}) : {};

/** Runs the app's own tests outside of any sandbox, as the person would. */
function runItsTests(folder: string): { code: number | null; output: string } {
	const command = scriptsOf(folder).test ? ['npm', 'test', '--silent'] : ['node', '--test'];
	const done = spawnSync(command[0], command.slice(1), { cwd: folder, encoding: 'utf8', timeout: 120_000, env: { ...process.env, NODE_OPTIONS: '', CI: '1' } });
	return { code: done.status, output: `${done.stdout}${done.stderr}`.slice(-4000) };
}

/** Starts the app and names its address. */
async function startApp(folder: string): Promise<{ url: string; stop: () => void }> {
	if (scriptsOf(folder).start) {
		const port = 4300 + Math.floor(Math.random() * 500);
		const started: ChildProcess = spawn('npm', ['start', '--silent'], { cwd: folder, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '', PORT: String(port) } });
		let output = '';
		started.stdout?.on('data', (chunk) => (output += chunk));
		started.stderr?.on('data', (chunk) => (output += chunk));
		const stop = (): void => {
			if (started.pid && started.exitCode === null) process.kill(-started.pid);
		};
		for (let i = 0; i < 60; i++) {
			const named = output.match(/localhost:(\d+)|127\.0\.0\.1:(\d+)/);
			for (const at of new Set([Number(named?.[1] ?? named?.[2] ?? port), port])) {
				const up = await fetch(`http://localhost:${at}/`).then((answer) => answer.ok, () => false);
				if (up) return { url: `http://localhost:${at}/`, stop };
			}
			await new Promise((next) => setTimeout(next, 500));
		}
		stop();
		throw new Error(`The app did not start: ${output.slice(-1500)}`);
	}
	const page = filesOf(folder).find((file) => file.endsWith('index.html'));
	if (!page) throw new Error(`The app has no page: ${filesOf(folder).join(', ')}`);
	const server = createServer((request, response) => {
		const file = join(folder, normalize(decodeURIComponent(new URL(request.url || '/', 'http://x').pathname)));
		if (!file.startsWith(folder) || !existsSync(file) || statSync(file).isDirectory()) return void response.writeHead(404).end();
		response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
	});
	await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
	return { url: `http://localhost:${(server.address() as AddressInfo).port}/${page}`, stop: () => void server.close() };
}

/** Adds a to-do the way a person does: type it and press Enter. */
async function addTodo(page: Page, words: string): Promise<void> {
	const field = page.locator('input[type="text"], input:not([type]), textarea').first();
	await field.fill(words);
	await field.press('Enter');
}

module.exports = { addTodo, filesOf, runItsTests, startApp };
