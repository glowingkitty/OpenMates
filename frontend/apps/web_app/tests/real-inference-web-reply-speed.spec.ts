/* eslint-disable @typescript-eslint/no-require-imports -- shared test fixtures use CommonJS. */
// proof-audio: not_required reason=text reply timing only, no audio is played or recorded
// contract-test-file: tooling
import { runWebSpeedProbe } from './helpers/web-speed-probe';
import type { RealInferenceModel } from './helpers/real-inference-model';

const { test, expect } = require('./helpers/cookie-audit');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { inRealInferenceCi, requireRealInference } = require('./helpers/real-inference-guard');
const { readModelProviderReceipt } = require('./helpers/real-inference-model');
const { workflowApiUrl } = require('./helpers/workflow-cli-e2e-helpers');

test.use({ serviceWorkers: 'allow', viewport: { width: 1680, height: 1000 } });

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

	test(`measures 20 web reply starts with ${model.displayName}`, async ({ page, baseURL }, testInfo) => {
		test.setTimeout(20 * 60 * 1000);
		if (!inRealInferenceCi()) throw new Error('Reply-speed measurement requires the isolated CI stack');
		requireRealInference('Web reply speed', baseURL);
		const apiUrl = workflowApiUrl();
		const before = readModelProviderReceipt(model);

		await runWebSpeedProbe(page, {
			origin: baseURL,
			output: testInfo.outputPath('web-reply-speed.json'),
			sends: 20,
			opens: 0,
			modelQuery: model.query,
			modelName: model.displayName,
			typeDelayMs: 40,
			pauseBeforeSendMs: 300,
			login: loginToTestAccount,
			verify: async (page, turn, index) => {
				await expect(page.getByTestId('message-assistant').last().getByTestId('generated-by'))
					.toContainText(model.generatedBy);
				if (!turn) throw new Error(`Sample ${index + 1} did not send a durable admission frame`);
				const response = await page.request.get(`${apiUrl}/v1/debug/turn-timeline/${encodeURIComponent(turn)}`);
				expect(response.status()).toBe(200);
				const { marks } = await response.json() as { marks: Record<string, number> };
				expect(marks.stream_first_chunk, 'Server recorded the first stream chunk').toBeGreaterThan(0);
				return marks;
			},
		});

		const after = readModelProviderReceipt(model);
		const directCalls = after.directCalls - before.directCalls;
		console.log(`[web-reply-speed] ${model.displayName} via ${after.provider}: ${directCalls} calls`);
		expect(directCalls).toBeGreaterThanOrEqual(20);
		expect(after.openRouterRequests - before.openRouterRequests).toBe(0);
		expect(after.billingFailures - before.billingFailures).toBe(0);
	});
}
