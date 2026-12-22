/* eslint-disable @typescript-eslint/no-require-imports -- shared CLI fixtures are CommonJS. */
import { expect, test } from './helpers/cookie-audit';
import { skipIfFeaturesDisabled, skipWithoutCredentials } from './helpers/env-guard';
import { enableLiveFlag } from './helpers/live-collab';
import { verifyProjectEmbedFollowUp } from './helpers/project-embed-follow-up';
import { getTestAccount } from './signup-flow-helpers';

const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel, readModelProviderReceipt } = require('./helpers/real-inference-model');
const { createWorkflowCliHome, removeWorkflowCliHome, loginWorkflowCliViaPair, runWorkflowCli, workflowApiUrl } =
	require('./helpers/workflow-cli-e2e-helpers');

const account = getTestAccount();
const model = realInferenceModel('simple');
const modelId = model.cliId;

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
		let previousDirectResponses = readModelProviderReceipt(model).directCalls;
		await verifyProjectEmbedFollowUp(page, {
			prompt: question => question,
			verify: async currentPage => {
				const assistant = currentPage.getByTestId('message-assistant').last();
				await expect(assistant.getByTestId('generated-by'))
					.toContainText(model.generatedBy, { timeout: 180_000 });
				await expect(assistant).toHaveAttribute('data-streaming', 'false', { timeout: 60_000 });
				const receipt = readModelProviderReceipt(model);
				await testInfo.attach('direct-provider-receipt', { body: JSON.stringify(receipt), contentType: 'application/json' });
				expect(receipt.directCalls).toBeGreaterThan(previousDirectResponses);
				expect(receipt.openRouterRequests).toBe(0);
				expect(receipt.billingFailures).toBe(0);
				previousDirectResponses = receipt.directCalls;
				await expect(assistant).toContainText('Linden', { timeout: 180_000 });
			}
		});
	} finally {
		removeWorkflowCliHome(home);
	}
});
