/**
 * The runner as a person's computer with the real Claude Code on it, for
 * real-inference-local-agent-*.spec.ts.
 *
 * The official program is installed unmodified from the npm registry in one fixed version. It gets no
 * key: a wrapper named `claude` points it at a loopback address in this test process, and only that adds
 * the test key of the job (env LOCAL_AGENT_TEST_KEY) on the way to the provider. The product starts the
 * program as it does on any computer and has no part in this. The address takes only the two test models,
 * forwards only to the provider's own host and counts requests and tokens. Nothing here prints the key.
 * It replaces only the sign-in with a subscription, which no test can prove.
 */
export {};

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- this helper is CommonJS, shared with other specs
const { realInferenceModel } = require('./real-inference-model');

/** The version the adapter was checked with; packages/openmates-rust/src/source_host/agents/claude.rs. */
const CLAUDE_VERSION = '2.1.348';
const PROVIDER = 'https://api.anthropic.com';
const MAX_REQUESTS = 300;
const REPOSITORY_ROOT = resolve(__dirname, '../../../../..');
const CONFINED_BWRAP = '/usr/libexec/openmates-bwrap';

export interface ModelCalls {
	requests: number;
	refused: string[];
	failed: number[];
	models: Record<string, number>;
	inputTokens: number;
	cachedTokens: number;
	outputTokens: number;
}

export interface AgentMachine {
	/** Folder to put first in the host's PATH. */
	bin: string;
	/** The model the program is told to use, as the provider names it. */
	model: string;
	calls: ModelCalls;
	close(): Promise<void>;
}

/** The provider's name of a test model, without the app's provider prefix. */
const nameOf = (tier: 'simple' | 'complex'): string => realInferenceModel(tier).cliId.split('/').pop() as string;

/** Takes the key out of the environment, so that no process of this test inherits it. */
function takeKey(): string {
	const key = process.env.LOCAL_AGENT_TEST_KEY || '';
	delete process.env.LOCAL_AGENT_TEST_KEY;
	if (!key) throw new Error('The job has no test key for the agent (LOCAL_AGENT_TEST_KEY).');
	return key;
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}

/** The parts of the provider's stream that are counted. */
interface StreamEvent {
	type?: string;
	message?: { model?: string; usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number } };
	usage?: { output_tokens?: number };
}

/** Adds up the token counts that the provider's stream names. */
function count(calls: ModelCalls, text: string): void {
	for (const line of text.split('\n')) {
		if (!line.startsWith('data: ')) continue;
		let event: StreamEvent;
		try {
			event = JSON.parse(line.slice(6));
		} catch {
			continue;
		}
		if (event.type === 'message_start') {
			const model = String(event.message?.model);
			calls.models[model] = (calls.models[model] ?? 0) + 1;
			calls.inputTokens += (event.message?.usage?.input_tokens ?? 0) + (event.message?.usage?.cache_creation_input_tokens ?? 0);
			calls.cachedTokens += event.message?.usage?.cache_read_input_tokens ?? 0;
		}
		if (event.type === 'message_delta') calls.outputTokens += event.usage?.output_tokens ?? 0;
	}
}

async function forward(key: string, allowed: string[], calls: ModelCalls, request: IncomingMessage, response: ServerResponse): Promise<void> {
	const path = new URL(request.url || '/', PROVIDER);
	const body = await bodyOf(request);
	const refuse = (why: string): void => {
		calls.refused.push(why);
		response.writeHead(400, { 'content-type': 'application/json' });
		response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: why } }));
	};
	if (request.method !== 'POST' || !['/v1/messages', '/v1/messages/count_tokens'].includes(path.pathname)) {
		return refuse(`${request.method} ${path.pathname}`);
	}
	const model = String(JSON.parse(body.toString('utf8')).model);
	if (!allowed.includes(model)) return refuse(`model ${model}`);
	if (++calls.requests > MAX_REQUESTS) return refuse('too many requests');
	const headers: Record<string, string> = { 'content-type': 'application/json', 'x-api-key': key };
	for (const name of ['anthropic-version', 'anthropic-beta', 'accept', 'user-agent']) {
		const value = request.headers[name];
		if (typeof value === 'string') headers[name] = value;
	}
	const stopped = new AbortController();
	response.on('close', () => stopped.abort());
	const answer = await fetch(`${PROVIDER}${path.pathname}${path.search}`, { method: 'POST', headers, body: new Uint8Array(body), signal: stopped.signal });
	if (!answer.ok) calls.failed.push(answer.status);
	response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
	if (!answer.body) return void response.end();
	let seen = '';
	for await (const chunk of Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0])) {
		seen += chunk.toString();
		response.write(chunk);
	}
	count(calls, seen);
	response.end();
}

/** What a person on Linux installs so that commands can run: bubblewrap and the confined launcher. */
function installSandbox(): void {
	if (process.platform !== 'linux') return;
	const sudo = (args: string[]): void => void execFileSync('sudo', ['-n', ...args], { stdio: 'inherit', timeout: 180_000 });
	if (!existsSync('/usr/bin/bwrap')) {
		sudo(['apt-get', 'update', '-qq']);
		sudo(['apt-get', 'install', '-y', '-qq', 'bubblewrap']);
	}
	// Where the system blocks plain bubblewrap (Ubuntu with AppArmor), a person also installs our launcher.
	// The CLI itself decides which of the two it trusts.
	const plain = spawnSync('/usr/bin/bwrap', ['--unshare-all', '--ro-bind', '/', '/', '--', '/bin/true'], { timeout: 30_000 });
	if (plain.status !== 0) {
		const user = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
		sudo(['python3', '-I', join(REPOSITORY_ROOT, 'scripts/setup_remote_command_apparmor.py'), '--user', user]);
		if (!existsSync(CONFINED_BWRAP)) throw new Error('The confined command launcher is missing.');
	}
	// The sandbox sees system folders only, so Node.js has to be installed for the whole computer.
	if (!existsSync('/usr/bin/node') && !existsSync('/usr/local/bin/node')) {
		sudo(['install', '-m', '755', process.execPath, '/usr/local/bin/node']);
	}
}

/** Sets this computer up; `scratch` is a folder of the test. */
async function prepareAgentMachine(scratch: string): Promise<AgentMachine> {
	const key = takeKey();
	installSandbox();
	const installed = join(scratch, 'claude-code');
	execFileSync('npm', ['install', '--global', '--prefix', installed, '--no-audit', '--no-fund', `@anthropic-ai/claude-code@${CLAUDE_VERSION}`],
		{ stdio: ['ignore', 'ignore', 'inherit'], timeout: 300_000 });
	const program = join(installed, 'bin/claude');
	const version = execFileSync(program, ['--version'], { encoding: 'utf8' });
	if (!version.startsWith(CLAUDE_VERSION)) throw new Error(`Unexpected Claude Code version: ${version.trim()}`);

	const model = nameOf('complex');
	const calls: ModelCalls = { requests: 0, refused: [], failed: [], models: {}, inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
	const server: Server = createServer((request, response) => {
		forward(key, [model, nameOf('simple')], calls, request, response).catch((error) => {
			// The program stopped waiting, or the provider did not answer; never the request itself in a log.
			if (!response.headersSent) response.writeHead(502);
			response.end();
			if (error?.name !== 'AbortError') calls.failed.push(0);
		});
	});
	await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
	const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	const bin = join(scratch, 'bin');
	const home = join(scratch, 'claude-home');
	mkdirSync(bin, { recursive: true });
	mkdirSync(home, { recursive: true });
	writeFileSync(join(bin, 'claude'), `#!/bin/sh
export HOME='${home}' ANTHROPIC_BASE_URL='${address}' ANTHROPIC_API_KEY='unused'
export ANTHROPIC_MODEL='${model}' ANTHROPIC_DEFAULT_HAIKU_MODEL='${nameOf('simple')}'
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1
exec '${program}' "$@"
`);
	chmodSync(join(bin, 'claude'), 0o755);
	return {
		bin, model, calls,
		close: () => new Promise((closed) => {
			server.closeAllConnections();
			server.close(() => closed());
		})
	};
}

module.exports = { installSandbox, prepareAgentMachine };
