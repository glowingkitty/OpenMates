// contract-test-file: infrastructure
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { stopFixtureProcess } from './project-remote-fixture';

/** Attach a disposable folder and import its root instructions as the Project's default Focus. */
export async function connectFocusMachine(apiUrl: string, name: string, instructions: string, cli: string) {
  const repo = resolve(__dirname, '../../../..', '..');
  const scratch = mkdtempSync(join(tmpdir(), 'openmates-focus-proof-'));
  const folder = join(scratch, name);
  const stateDir = join(scratch, 'session');
  const env: NodeJS.ProcessEnv = { ...process.env, OPENMATES_STATE_DIR: stateDir, OPENMATES_PROFILE: '' };
  delete env.OPENMATES_API_KEY;
  delete env.OPENMATES_CLI_SESSION_PATH;
  let host: ReturnType<typeof spawn> | undefined;
  const close = async () => {
    try {
      if (host?.pid) await stopFixtureProcess(host);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };
  try {
    mkdirSync(folder);
    writeFileSync(join(folder, 'AGENTS.md'), instructions);
    execFileSync('node', [join(repo, 'scripts/openmates_cli_test_account.mjs'),
      'login', '--slot', '', '--api-url', apiUrl], { cwd: repo, env, timeout: 180_000, stdio: 'ignore' });
    const args = ['--api-url', apiUrl];
    host = spawn(cli, [...args, 'remote-access', '--path', folder, '--project', 'new', '--personal',
      '--write-policy', 'apply_and_show', '--json'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    const output = createInterface({ input: host.stdout! });
    try {
      await new Promise<void>((ready, reject) => {
        const timer = setTimeout(() => reject(new Error('The disposable Project source did not connect')), 90_000);
        const clear = () => clearTimeout(timer);
        host!.once('error', error => { clear(); reject(error); });
        host!.once('exit', code => { clear(); reject(new Error(`The disposable Project source exited (${code})`)); });
        output.on('line', line => {
          if (!line.includes('remote_access_lifecycle') || !/"state"\s*:\s*"connected"/.test(line)) return;
          clear();
          ready();
        });
      });
    } finally {
      output.close();
      host.stdout?.resume();
    }
    const list = execFileSync(cli, [...args, 'projects', 'list', '--personal', '--json'],
      { env, encoding: 'utf8', timeout: 30_000 });
    const result = JSON.parse(list);
    const projects: { project_id: string; name: string }[] = Array.isArray(result) ? result : result.projects;
    const id = projects.find(project => project.name === name)?.project_id;
    if (!id) throw new Error('The connected Project was not listed');
    return { id, name, close };
  } catch (error) {
    await close();
    throw error;
  }
}
