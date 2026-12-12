/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/* eslint-disable @typescript-eslint/no-explicit-any -- pages and CLI JSON bodies are untyped test data. */
/**
 * The released native CLI openmates-v0.1.0-alpha.2 as a "v1-only" Team client.
 *
 * It claims rotated Team keys through its OMTK1 copy and never announces the
 * `pq-envelopes-v2` capability. The asset is downloaded from the public release,
 * verified against a pinned SHA-256 and run with an isolated HOME and state dir.
 * Configuration (read from the tag's source): OPENMATES_API_URL, OPENMATES_APP_URL,
 * OPENMATES_STATE_DIR; OPENMATES_API_KEY and OPENMATES_PROFILE are unset so pairing
 * is a normal browser pair login; no desktop keyring (D-Bus unreachable) so the
 * owner-only file credential store is used.
 */
export {};
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { expect } = require('./cookie-audit');

export const ALPHA2_ASSET = 'openmates-0.1.0-alpha.2-x86_64-unknown-linux-gnu.tar.gz';
export const ALPHA2_SHA256 = 'a57e41d6b46365062ae81a24f681623410f6390935be2ea8f4826d17f79ca4c3';
const ALPHA2_URL = `https://github.com/glowingkitty/OpenMates/releases/download/openmates-v0.1.0-alpha.2/${ALPHA2_ASSET}`;

export type Alpha2Result = { code: number | null; stdout: string; stderr: string };

/** Download, verify and extract the release binary into `dir`; returns its path. */
export async function installAlpha2Cli(dir: string): Promise<string> {
	let bytes: Buffer;
	try {
		const response = await fetch(ALPHA2_URL, { redirect: 'follow', signal: AbortSignal.timeout(180_000) });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		bytes = Buffer.from(await response.arrayBuffer());
	} catch (error) {
		throw new Error(`Could not download the alpha.2 CLI release asset (CI egress may have blocked github.com release downloads): ${String(error)}`);
	}
	const digest = createHash('sha256').update(bytes).digest('hex');
	if (digest !== ALPHA2_SHA256) throw new Error(`alpha.2 CLI asset hash ${digest} does not match the pinned ${ALPHA2_SHA256}`);
	fs.mkdirSync(dir, { recursive: true });
	const archive = path.join(dir, ALPHA2_ASSET);
	fs.writeFileSync(archive, bytes);
	execFileSync('tar', ['-xzf', archive, '-C', dir]);
	const binary = path.join(dir, ALPHA2_ASSET.replace(/\.tar\.gz$/, ''), 'openmates');
	fs.chmodSync(binary, 0o755);
	return binary;
}

export function alpha2Env(home: string, apiUrl: string, appUrl: string): Record<string, string | undefined> {
	return {
		...process.env,
		HOME: home,
		OPENMATES_STATE_DIR: path.join(home, '.openmates-rust'),
		OPENMATES_API_URL: apiUrl,
		OPENMATES_APP_URL: appUrl,
		OPENMATES_API_KEY: undefined,
		OPENMATES_PROFILE: undefined,
		DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/openmates-ci-no-bus',
		NO_COLOR: '1',
	};
}

export function runAlpha2(binary: string, env: Record<string, string | undefined>, args: string[], timeoutMs = 120_000): Promise<Alpha2Result> {
	return new Promise((resolve, reject) => {
		const child = spawn(binary, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk: Buffer) => { stdout += String(chunk); });
		child.stderr.on('data', (chunk: Buffer) => { stderr += String(chunk); });
		const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`alpha.2 CLI timed out: ${args.join(' ')}`)); }, timeoutMs);
		child.once('error', (error) => { clearTimeout(timer); reject(error); });
		child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
	});
}

/** Pair the alpha.2 CLI with the account that is signed in on `page`. */
export async function pairAlpha2(binary: string, env: Record<string, string | undefined>, page: any): Promise<string> {
	// alpha.2 refuses `login` unless stdin is a terminal, so it pairs on a PTY.
	const child = spawn('python3', [path.join(__dirname, 'cli_pty_run.py'), binary, 'login'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
	let output = '';
	child.stdout.on('data', (chunk: Buffer) => { output += String(chunk); });
	child.stderr.on('data', (chunk: Buffer) => { output += String(chunk); });
	const exited = new Promise<number | null>((resolve, reject) => {
		const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`alpha.2 CLI pairing timed out:\n${output}`)); }, 90_000);
		child.once('close', (code) => { clearTimeout(timer); resolve(code); });
	});
	try {
		let token = '';
		await expect.poll(() => { token = output.match(/pair=([A-Z0-9]{6})/)?.[1] ?? ''; return token.length; }, { timeout: 30_000 }).toBe(6);
		await page.goto(new URL(`/#pair=${token}`, page.url()).toString());
		await page.getByTestId('pair-allow-button').click();
		const pin = (await page.getByTestId('pair-pin-display').innerText()).replace(/\s/g, '');
		expect(pin).toMatch(/^[A-Z0-9]{6}$/);
		await expect.poll(() => output.includes('Pairing PIN from the browser:'), { timeout: 30_000 }).toBe(true);
		child.stdin.write(`${pin}\n`);
		expect(await exited, `alpha.2 CLI pairing failed:\n${output}`).toBe(0);
		expect(output).toContain('Logged in.');
		return output;
	} finally {
		if (child.exitCode === null) child.kill('SIGTERM');
		await exited.catch(() => undefined);
	}
}
