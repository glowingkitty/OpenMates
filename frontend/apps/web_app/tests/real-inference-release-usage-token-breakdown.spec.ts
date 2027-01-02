/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=release_gate_wrapper_of_usage-token-breakdown_which_records_its_own_video
// contract-test-file: tooling
/**
 * Release-gate run of usage-token-breakdown.spec.ts with real provider inference (TASK-6635).
 *
 * The release journey sends live AI requests, so it runs in the keyed isolated
 * stack of the protected `real-inference` environment (manifest group
 * `real_inference`) and never against dev. This file only enforces that
 * guard and then registers the original journey with a code-skill prompt (see below): no mocks, no
 * weakened assertions. The release evidence counts a pass of this spec as
 * proof of the canonical `usage-token-breakdown.spec.ts` journey (scripts/release_journey_evidence.py).
 */
export {};

const { requireRealInference } = require('./helpers/real-inference-guard');
const { useRealInferenceDefaultModel } = require('./helpers/real-inference-release');
const { test } = require('./console-monitor');
const { configureCloudSignupUiForCi } = require('./signup-flow-helpers');

requireRealInference(
	'usage-token-breakdown release journey',
	process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'http://localhost:5173'
);

// The sandbox search provider key has a monthly quota that the shared dev usage can
// exhaust, which would leave the search skills unbilled. The journey needs billed
// app skills, not search specifically, so it runs a code skill backed by the sandbox
// code provider. Every assertion of the original journey stays unchanged.
// The code skill asks once for the user's permission to send code to its sandbox; the journey allows it.
process.env.OPENMATES_USAGE_JOURNEY_E2B_CONSENT ??= '1';
process.env.OPENMATES_USAGE_JOURNEY_PROMPT ??=
	'Write a Python file main.py with this code, run the file with the code runner and tell me its output: print(sum(range(1, 101)))';

useRealInferenceDefaultModel(test);

// The billing journey runs on the private-cloud stack: the browser must see the
// official-cloud edition (Billing in Settings), like the other billing journeys.
test.beforeEach(async ({ page }: { page: import('@playwright/test').Page }) => {
	await configureCloudSignupUiForCi(page);
});

require('./usage-token-breakdown.spec');
