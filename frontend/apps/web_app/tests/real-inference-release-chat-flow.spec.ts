/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=release_gate_wrapper_of_chat-flow_which_records_its_own_video
// contract-test-file: tooling
/**
 * Release-gate run of chat-flow.spec.ts with real provider inference (TASK-6635).
 *
 * The release journey sends live AI requests, so it runs in the keyed isolated
 * stack of the protected `real-inference` environment (manifest group
 * `real_inference`) and never against dev. This file only enforces that
 * guard and then registers the original journey unchanged: no mocks, no
 * weakened assertions. The release evidence counts a pass of this spec as
 * proof of the canonical `chat-flow.spec.ts` journey (scripts/release_journey_evidence.py).
 */
export {};

const { requireRealInference } = require('./helpers/real-inference-guard');
const { useRealInferenceDefaultModel } = require('./helpers/real-inference-release');
const { test } = require('./console-monitor');

requireRealInference(
	'chat-flow release journey',
	process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'http://localhost:5173'
);

useRealInferenceDefaultModel(test);

require('./chat-flow.spec');
