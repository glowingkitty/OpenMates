import { test } from './helpers/cookie-audit';
import { loginToTestAccount, waitForAssistantMessage } from './helpers/chat-test-helpers';
import { skipIfFeaturesDisabled, skipWithoutCredentials } from './helpers/env-guard';
import { enableLiveFlag } from './helpers/live-collab';
import { verifyProjectEmbedFollowUp } from './helpers/project-embed-follow-up';
import { getTestAccount, withMockMarker } from './signup-flow-helpers';

const { email, password, otpKey } = getTestAccount();

// contract-test: direct surface=gui.web assertions=projects.items.embed-follow-up,shared-embed-fullscreen.followup
test('routes embed follow-ups across chat, Projects and message suggestions', async ({ page, context }, testInfo) => {
	test.setTimeout(480_000);
	test.skip(!process.env.E2E_USE_MOCKS, 'Uses the committed reply fixture on the isolated stack.');
	skipWithoutCredentials(test, email, password, otpKey);
	await skipIfFeaturesDisabled(test, page, ['platform:projects']);
	await enableLiveFlag(context);
	await page.addInitScript(() => sessionStorage.setItem("openmates:send-prep-timing", "1"));
	await loginToTestAccount(page);
	try {
		await verifyProjectEmbedFollowUp(page, {
			prompt: question => withMockMarker(question, 'ai_lang_turn2_english', 'instant'),
			verify: async currentPage => {
				await waitForAssistantMessage(currentPage, { contains: 'Paris', timeout: 120_000 });
			}
		});
	} catch (error) {
		const state = await page.evaluate(() => {
			const debug = window as Window & {
				__openmatesAppsHandoffDebug?: string[];
				__openmatesSendPrepPhases?: Array<{ phase: string }>;
				__openmatesLastPreflightDebug?: { step?: string };
			};
			const results = document.querySelector<HTMLElement>('[data-testid="chat-search-suggestions"]');
			return {
				handoff: debug.__openmatesAppsHandoffDebug,
				phases: debug.__openmatesSendPrepPhases?.slice(-30).map(entry => entry.phase),
				preflight: debug.__openmatesLastPreflightDebug?.step,
				clearance: results && getComputedStyle(results).marginBottom
			};
		});
		await testInfo.attach('handoff-and-layout', { body: JSON.stringify(state), contentType: 'application/json' });
		throw error;
	}
});
