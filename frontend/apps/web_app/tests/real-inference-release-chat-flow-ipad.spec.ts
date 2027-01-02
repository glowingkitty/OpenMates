/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=release_gate_wrapper_of_chat-flow_which_records_its_own_video
// contract-test-file: tooling
/**
 * chat-flow.spec.ts at upright iPad size (834 x 1194) with real provider inference.
 *
 * The laptop run is real-inference-release-chat-flow.spec.ts. This file changes only the
 * size of the window: same journey, same assertions, no mocks. It shows that the
 * current app still sends a question and gets its answer on this screen.
 */
export {};

const { requireRealInference } = require('./helpers/real-inference-guard');
const { useRealInferenceDefaultModel } = require('./helpers/real-inference-release');
const { test } = require('./console-monitor');

requireRealInference(
	'chat-flow at upright iPad size',
	process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'http://localhost:5173'
);

useRealInferenceDefaultModel(test);
test.use({ viewport: { width: 834, height: 1194 } });

require('./chat-flow.spec');
