/* eslint-disable @typescript-eslint/no-require-imports -- shared test fixtures use CommonJS. */
// proof-audio: not_required reason=text reply timing only, no audio is played or recorded
// contract-test-file: tooling
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runWebSpeedProbe } from './helpers/web-speed-probe';
import type { RealInferenceModel } from './helpers/real-inference-model';

const { test, expect } = require('./helpers/cookie-audit');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { inRealInferenceCi, requireRealInference } = require('./helpers/real-inference-guard');
const { readModelProviderReceipt } = require('./helpers/real-inference-model');
const { workflowApiUrl } = require('./helpers/workflow-cli-e2e-helpers');
const root = path.resolve(__dirname, '../../../..');
const specName = 'real-inference-web-reply-speed.spec.ts';

test.use({ serviceWorkers: 'allow', viewport: { width: 1680, height: 1000 } });

test.beforeAll(() => {
	const config = readFileSync(path.join(root, 'backend/config/backend_config.dev.yml'), 'utf8');
	const warmSetting = config.match(/^ {2}chat_reply_warm_sessions: (true|false)$/m)?.[1];
	expect(warmSetting, 'The benchmark candidate declares its warm session setting').toBeDefined();
	expectWarmSessions = warmSetting === 'true';
	// Candidate tests can use the guarded fixture on E2B before the trusted
	// runner's spec allowlist catches up. The helper is idempotent on retries.
	const receipt = execFileSync('python3', ['-c', `
import json
import sys
sys.path.insert(0, "scripts")
from ci_environment import COMPOSE_PATH, compose, require_runner
from ci_real_inference_recovery_epoch import activate_real_inference_recovery

proof = activate_real_inference_recovery(${JSON.stringify(specName)}, compose_path=COMPOSE_PATH,
                                        require_runner=require_runner, compose=compose,
                                        report_warm_sessions=True)
print(json.dumps(proof))
`], {
		cwd: root, env: { ...process.env, OPENMATES_CI_SOURCE_ROOT: root }, encoding: 'utf8', timeout: 90_000,
	});
	const proof = JSON.parse(receipt.trim().split('\n').at(-1) ?? '');
	expect(proof).toMatchObject({
		protocol_epoch: 1, sends_paused: false, legacy_in_flight: 0, warm_sessions: expectWarmSessions,
	});
});

let expectWarmSessions = true;

function aiWorkerMemory(): string {
	const compose = path.join(root, 'test-results/ci-private/compose.json');
	const container = execFileSync('docker', ['compose', '-f', compose, 'ps', '-q', 'ai-worker'], {
		cwd: root, encoding: 'utf8', timeout: 10_000,
	}).trim();
	if (!/^[a-f0-9]{12,64}$/.test(container)) throw new Error('Expected exactly one isolated AI worker container');
	return execFileSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', container], {
		cwd: root, encoding: 'utf8', timeout: 10_000,
	}).trim();
}

for (const name of ['Haiku', 'Sonnet']) {
	const modelId = `claude-${name.toLowerCase()}-5-5`;
	const model: RealInferenceModel = {
		provider: 'anthropic',
		providerLabel: 'Anthropic direct',
		cliId: `anthropic/${modelId}`,
		query: modelId,
		displayName: `Claude ${name} 5.5`,
		generatedBy: new RegExp(`Claude ${name} 5\\.5`),
		directCallLog: new RegExp(`Anthropic Direct API \\((?:[\\w-]+/)?${modelId}\\): Attempting chat completion`, 'g'),
	};

	test(`measures 20 web reply starts across five chats with ${model.displayName}`, async ({ page, baseURL }, testInfo) => {
		test.setTimeout(20 * 60 * 1000);
		if (!inRealInferenceCi()) throw new Error('Reply-speed measurement requires the isolated CI stack');
		requireRealInference('Web reply speed', baseURL);
		const apiUrl = workflowApiUrl();
		const before = readModelProviderReceipt(model);
		const workerMemoryBefore = aiWorkerMemory();
		const warmStages = new Map<string, number>();

		let supportsUnfocusedInline = false;
		page.on('websocket', socket => {
			socket.on('framereceived', ({ payload }) => {
				if (typeof payload !== 'string' || !payload.includes('chat_turn_admit_inline_unfocused_v1')) return;
				const frame = JSON.parse(payload);
				if (frame.type === 'server_capabilities' &&
					frame.payload?.capabilities?.includes('chat_turn_admit_inline_unfocused_v1')) {
					supportsUnfocusedInline = true;
				}
			});
		});

		const report = await runWebSpeedProbe(page, {
			origin: baseURL,
			output: testInfo.outputPath('web-reply-speed.json'),
			sends: 20,
			opens: 0,
			modelQuery: model.query,
			modelName: model.displayName,
			typeDelayMs: 40,
			pauseBeforeSendMs: 300,
			turnsPerChat: 4,
			login: loginToTestAccount,
			verify: async (page, turn, index) => {
				await expect(page.getByTestId('message-assistant').last().getByTestId('generated-by'))
					.toContainText(model.generatedBy);
				if (!turn) throw new Error(`Sample ${index + 1} did not send a durable admission frame`);
				const response = await page.request.get(`${apiUrl}/v1/debug/turn-timeline/${encodeURIComponent(turn)}`);
				expect(response.status()).toBe(200);
				const { marks } = await response.json() as { marks: Record<string, number> };
				expect(marks.stream_first_chunk, 'Server recorded the first stream chunk').toBeGreaterThan(0);
				for (const stage of Object.keys(marks).filter(key => /(^|_)warm_chat_/.test(key))) {
					warmStages.set(stage, (warmStages.get(stage) ?? 0) + 1);
				}
				if (index === 7 && expectWarmSessions) {
					console.log('[web-reply-speed] Warm path after two chats', Object.fromEntries(warmStages));
					expect(warmStages.get('warm_chat_session_claimed') ?? 0,
						'At least one follow-up actually reused its worker after two chats').toBeGreaterThan(0);
				}
				return marks;
			},
		});
		const workerMemoryPath = testInfo.outputPath('ai-worker-memory.json');
		writeFileSync(workerMemoryPath, JSON.stringify({ before: workerMemoryBefore, after: aiWorkerMemory() }));
		await testInfo.attach('ai-worker-memory', {
			contentType: 'application/json',
			path: workerMemoryPath,
		});
		expect(report.sends.filter(sample => sample.turn_in_chat === 0)).toHaveLength(5);
		const warm = report.sends.filter(sample => {
			const marks = sample.server as Record<string, number>;
			return Boolean(marks.warm_chat_session_claimed);
		});
		if (expectWarmSessions) {
			expect(warm.length, 'At least one follow-up actually reused its worker').toBeGreaterThan(0);
		} else {
			expect(warm, 'The control runtime disables warm sessions').toHaveLength(0);
		}
		for (const sample of warm) {
			const marks = sample.server as Record<string, number>;
			expect(sample.turn_in_chat).not.toBe(0);
			expect(marks.worker_preprocess_done).toBeGreaterThan(marks.warm_chat_session_claimed);
			expect(marks.worker_pre_model_stream).toBeGreaterThanOrEqual(marks.worker_preprocess_done);
		}

		const inline = report.sends.filter(sample => {
			const phases = sample.inline_phases as string[];
			const marks = sample.server as Record<string, number>;
			return phases.includes('routing') && phases.includes('details') && marks.api_inline_context_stored
				&& !marks.api_context_routing_socket && !marks.api_context_details_socket;
		}).length;
		console.log(`[web-reply-speed] ${model.displayName}: ${inline}/${report.sends.length} used both inline phases`);
		if (supportsUnfocusedInline) {
			expect(inline, 'The advertised inline path was used end to end').toBeGreaterThan(0);
			expect(report.sends.some(sample => {
				const marks = sample.server as Record<string, number>;
				return marks.api_inline_context_pair_committed > 0;
			}), 'The server committed a fresh inline Personal pair').toBe(true);
		}

		const after = readModelProviderReceipt(model);
		const directCalls = after.directCalls - before.directCalls;
		console.log(`[web-reply-speed] ${model.displayName} via ${after.provider}: ${directCalls} calls`);
		expect(directCalls).toBeGreaterThanOrEqual(20);
		expect(after.openRouterRequests - before.openRouterRequests).toBe(0);
		expect(after.billingFailures - before.billingFailures).toBe(0);
	});
}
