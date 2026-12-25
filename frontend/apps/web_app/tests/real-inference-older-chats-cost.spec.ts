/**
 * What a picture and a short title for an older chat cost and how long they take: 20 invented chats,
 * and four short questions, once per test-model tier. The measurement itself is Rust and uses the timeline service's own model
 * client; this file only builds it and starts it beside the isolated stack, where it reads the
 * throwaway key store and reaches the provider through the stack's restricted gateway.
 * The answers are attached, so the pictures of both models can be compared side by side.
 * Spec: specifications/features/timeline-older-chats/specification.yml
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { expect, test } from '@playwright/test';

const root = path.resolve(__dirname, '../../../..');
const composePath = path.join(root, 'test-results/ci-private/compose.json');
const IMAGE = 'openmates-timeline-service-measure';
const MODELS = 2;
const COSTED = 20;
const FORMS = 4;

interface Row {
	model: string;
	chat: number;
	wanted_form: string | null;
	picture: { template?: string } | null;
	left_out: string | null;
	seconds: number;
	cost_microusd: number | null;
	usable: boolean;
	error: string | null;
}

function docker(args: string[], timeout: number): string {
	return execFileSync('docker', args, { cwd: root, encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
}

/** The measurement's output; a failed Rust check still reports its rows before it fails the test. */
function measure(api: string): { output: string; passed: boolean } {
	try {
		const output = docker(
			['run', '--rm', '--network', `container:${api}`, '--volumes-from', `${api}:ro`,
				'-e', 'VAULT_URL=http://vault:8200', '-e', 'HTTPS_PROXY=http://runner-gateway:3128', IMAGE],
			1_500_000
		);
		return { output, passed: true };
	} catch (error) {
		const failed = error as { stdout?: string; stderr?: string };
		return { output: `${failed.stdout ?? ''}\n${failed.stderr ?? ''}`, passed: false };
	}
}

// Every attempt calls paid models, so a failed one is looked at before anybody repeats it.
test.describe.configure({ retries: 0 });

// contract-test: tooling
// eslint-disable-next-line no-empty-pattern -- The measurement needs no browser.
test('older chats: cost and time per chat for both test models', async ({}, testInfo) => {
	test.setTimeout(2_400_000);
	if (process.env.OPENMATES_CI_REAL_INFERENCE !== '1' || process.env.OPENMATES_CI_ISOLATED !== '1') {
		throw new Error('This measurement needs the isolated real-inference run');
	}
	docker(['build', '--target', 'measure', '-t', IMAGE, '-f', 'backend/core/timeline_service/Dockerfile', '.'], 900_000);
	const api = docker(['compose', '-f', composePath, 'ps', '-q', 'api'], 60_000).trim();
	const { output, passed } = measure(api);
	const rows: Row[] = output
		.split('\n')
		.filter((line) => line.startsWith('ROW '))
		.map((line) => JSON.parse(line.slice(4)));
	await testInfo.attach('older-chats-answers', { body: JSON.stringify(rows, null, 1), contentType: 'application/json' });
	const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
	for (const model of new Set(rows.map((row) => row.model))) {
		const mine = rows.filter((row) => row.model === model && !row.wanted_form);
		const costs = mine.map((row) => row.cost_microusd ?? 0).sort((a, b) => a - b);
		const seconds = mine.map((row) => row.seconds).sort((a, b) => a - b);
		console.log(
			`[OLDER_CHATS] ${model}: usable=${mine.filter((row) => row.usable).length}/${mine.length} ` +
				`total_usd=${(sum(costs) / 1e6).toFixed(4)} median_usd=${(costs[10] / 1e6).toFixed(5)} ` +
				`max_usd=${(costs[costs.length - 1] / 1e6).toFixed(5)} total_s=${sum(seconds).toFixed(0)} ` +
				`median_s=${seconds[10].toFixed(1)} max_s=${seconds[seconds.length - 1].toFixed(1)}`
		);
		const forms = rows.filter((row) => row.model === model && row.wanted_form);
		console.log(`[OLDER_CHATS] ${model} forms: ${forms.map((row) => `${row.wanted_form}->${row.picture?.template ?? row.left_out ?? 'none'}`).join(' ')}`);
		console.log(`[OLDER_CHATS] ${model} pictures: ${mine.map((row) => row.picture?.template ?? row.left_out ?? row.error ?? 'none').join(' ')}`);
	}
	// Error texts of the measurement name a kind only, never a key or a chat.
	expect(passed, output.split('\n').filter((line) => !line.startsWith('ROW ')).slice(-25).join('\n')).toBe(true);
	expect(rows).toHaveLength(MODELS * (COSTED + FORMS));
	for (const row of rows) expect(row.cost_microusd, `${row.model} ${row.chat}: the provider reported the cost`).toBeGreaterThan(0);
});
