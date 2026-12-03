/* eslint-disable @typescript-eslint/no-require-imports -- shared CLI fixtures are CommonJS. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from './helpers/cookie-audit';
import { skipIfFeaturesDisabled, skipWithoutCredentials } from './helpers/env-guard';
import { enableLiveFlag } from './helpers/live-collab';
import { verifyProjectEmbedFollowUp } from './helpers/project-embed-follow-up';
import { getTestAccount } from './signup-flow-helpers';

const { requireRealInference } = require('./helpers/real-inference-guard');
const { createWorkflowCliHome, removeWorkflowCliHome, loginWorkflowCliViaPair, runWorkflowCli, workflowApiUrl } =
	require('./helpers/workflow-cli-e2e-helpers');

const account = getTestAccount();
const modelId = 'google/gemini-3.8-flash';

function readProviderReceipt() {
	const root = path.resolve(__dirname, '../../../..');
	const compose = path.join(root, 'test-results/ci-private/compose.json');
	const logs = execFileSync('docker', ['compose', '-f', compose, 'logs', '--no-color', 'ai-worker', 'api'], {
		cwd: root, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024
	});
	const directResponses = logs.match(/Google stream response policy host=google_ai_studio model=gemini-3\.8-flash\b/g) ?? [];
	const openRouterRequests = logs.match(/OpenRouter Client.*(?:Attempting|fallback)/gi) ?? [];
	const billingFailures = logs.match(/Billing failed but continuing|Re-raising non-deferred billing error|Your credit balance could not be verified/gi) ?? [];
	return { provider: 'Google AI Studio direct', directResponses: directResponses.length,
		openRouterRequests: openRouterRequests.length, billingFailures: billingFailures.length };
}

// contract-test: direct surface=gui.web assertions=projects.items.embed-follow-up,shared-embed-fullscreen.followup
test('Project and search follow-ups create focused chats, and an inline follow-up stays in its chat', async ({ page, context }, testInfo) => {
	test.setTimeout(780_000);
	requireRealInference('Project embed follow-up', process.env.PLAYWRIGHT_TEST_BASE_URL);
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	await skipIfFeaturesDisabled(test, page, ['platform:projects']);
	await enableLiveFlag(context);

	const apiUrl = workflowApiUrl();
	const home = createWorkflowCliHome('project-embed-follow-up');
	try {
		await loginWorkflowCliViaPair(page, apiUrl, home, 'PROJECT_EMBED_FOLLOW_UP');
		const defaults = await runWorkflowCli(apiUrl, home, ['settings', 'ai', 'models', 'set-defaults',
			'--simple', modelId, '--complex', modelId, '--most-demanding', modelId, '--json']);
		expect(defaults.code, defaults.stderr).toBe(0);
		let previousDirectResponses = readProviderReceipt().directResponses;
		await verifyProjectEmbedFollowUp(page, {
			prompt: question => question,
			verify: async currentPage => {
				const assistant = currentPage.getByTestId('message-assistant').last();
				await expect(assistant.getByTestId('generated-by'))
					.toContainText('Gemini 3.8 Flash', { timeout: 180_000 });
				await expect(assistant).toHaveAttribute('data-streaming', 'false', { timeout: 60_000 });
				const receipt = readProviderReceipt();
				await testInfo.attach('direct-provider-receipt', { body: JSON.stringify(receipt), contentType: 'application/json' });
				expect(receipt.directResponses).toBeGreaterThan(previousDirectResponses);
				expect(receipt.openRouterRequests).toBe(0);
				expect(receipt.billingFailures).toBe(0);
				previousDirectResponses = receipt.directResponses;
				await expect(assistant).toContainText('Linden', { timeout: 180_000 });
			}
		});
	} finally {
		removeWorkflowCliHome(home);
	}
});
