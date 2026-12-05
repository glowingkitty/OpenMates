/**
 * Where a real-inference proof spec drives: the run's own stack, never a fixed dev host.
 *
 * In the protected real-inference CI group the stack is on localhost; the web app comes from
 * PLAYWRIGHT_TEST_BASE_URL and the API from OPENMATES_E2E_API_URL (or OPENMATES_API_URL). The
 * account is the CI test account of `getTestAccount()` (OPENMATES_TEST_ACCOUNT_* slots).
 * There is deliberately no app.dev default: a missing base URL is an error.
 *
 * Tests: frontend/apps/web_app/tests/helpers/proof-target.test.ts
 */

export {};

/** Web and API origin of the stack a proof drives. */
interface ProofTarget {
	baseUrl: string;
	apiUrl: string;
}

/** Resolve the proof target from `env`, failing when no stack is configured. */
function resolveProofTarget(env: NodeJS.ProcessEnv = process.env): ProofTarget {
	const baseUrl = (env.PLAYWRIGHT_TEST_BASE_URL || '').replace(/\/+$/, '');
	if (!baseUrl) {
		throw new Error('Set PLAYWRIGHT_TEST_BASE_URL to the stack under test; proofs have no default host.');
	}
	const explicitApi = env.OPENMATES_E2E_API_URL || env.OPENMATES_API_URL;
	const apiUrl = (explicitApi || baseUrl.replace('://app.', '://api.')).replace(/\/+$/, '');
	return { baseUrl, apiUrl };
}

module.exports = { resolveProofTarget };
