/**
 * The model a model-agnostic real-inference spec uses (owner rule, 5 Dec).
 *
 * Real-inference CI is always on, with Anthropic direct first: Claude Haiku 5.5
 * through the dev Anthropic key. Gemini 3.8 Flash is the fallback, chosen for the
 * whole lane with `OPENMATES_REAL_INFERENCE_MODEL=gemini` (the CI workflow reads the
 * repository variable of that name; default `anthropic`). The real-inference lane
 * has no OpenRouter key and its gateway admits no OpenRouter host, so an Anthropic
 * call there cannot silently fall back to OpenRouter.
 *
 * Specs that test one named model on purpose (a Gemini chat check, an image-model
 * check, Mercury) keep their own model and do not use this helper.
 *
 * Use:
 *   const { realInferenceModel, readModelProviderReceipt } = require('./helpers/real-inference-model');
 *   const model = realInferenceModel();
 *   // composer: type `@${model.query}` and pick model.displayName in the mention dropdown
 *   // CLI defaults: model.cliId; persisted reply: generated-by contains model.displayName
 *   // receipt: readModelProviderReceipt(model) after the reply, from the job's stack logs
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';

export type RealInferenceModel = {
	/** Provider that serves the call directly. */
	provider: 'anthropic' | 'google_ai_studio';
	/** Human label for logs and Task notes. */
	providerLabel: string;
	/** Model id for `openmates settings ai models set-defaults`. */
	cliId: string;
	/** Text typed after `@` in the composer to find the model. */
	query: string;
	/** Name the mention dropdown and the `generated-by` line show. */
	displayName: string;
	/** Matches the `generated-by` line of a reply from this model. */
	generatedBy: RegExp;
	/** One match per direct provider call in the ai-worker/api logs. */
	directCallLog: RegExp;
};

const ANTHROPIC: RealInferenceModel = {
	provider: 'anthropic',
	providerLabel: 'Anthropic direct',
	cliId: 'anthropic/claude-haiku-5-5',
	query: 'claude-haiku-5-5',
	displayName: 'Claude Haiku 5.5',
	generatedBy: /Claude Haiku 5\.5/,
	directCallLog: /Anthropic Direct API \((?:[\w-]+\/)?claude-haiku-5-5\): Attempting chat completion/g,
};

const GEMINI: RealInferenceModel = {
	provider: 'google_ai_studio',
	providerLabel: 'Google AI Studio direct',
	cliId: 'google/gemini-3.8-flash',
	query: 'gemini-3.8-flash',
	displayName: 'Gemini 3.8 Flash',
	generatedBy: /Gemini 3\.8 Flash/,
	directCallLog: /Google stream response policy host=google_ai_studio model=gemini-3\.8-flash\b/g,
};

/** Anthropic Haiku unless the lane is switched to the Gemini fallback. */
function realInferenceModel(): RealInferenceModel {
	const choice = (process.env.OPENMATES_REAL_INFERENCE_MODEL || 'anthropic').trim().toLowerCase();
	if (choice === 'anthropic') return ANTHROPIC;
	if (choice === 'gemini') return GEMINI;
	throw new Error(`OPENMATES_REAL_INFERENCE_MODEL must be anthropic or gemini, not ${choice}.`);
}

export type ProviderReceipt = {
	provider: string;
	directCalls: number;
	openRouterRequests: number;
	billingFailures: number;
};

/**
 * Count direct calls for `model` in the job's own stack logs (CI only: it reads the
 * job's private Compose file). A spec asserts `directCalls` grew and the other two
 * stay 0; any billing failure means the provider has no credits, so switch the lane.
 */
function readModelProviderReceipt(model: RealInferenceModel): ProviderReceipt {
	const root = path.resolve(__dirname, '../../../../..');
	const compose = path.join(root, 'test-results/ci-private/compose.json');
	const logs = execFileSync('docker', ['compose', '-f', compose, 'logs', '--no-color', 'ai-worker', 'api'], {
		cwd: root, encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
	});
	return {
		provider: model.providerLabel,
		directCalls: (logs.match(model.directCallLog) ?? []).length,
		openRouterRequests: (logs.match(/OpenRouter Client.*(?:Attempting|fallback)/gi) ?? []).length,
		billingFailures: (logs.match(
			/Billing failed but continuing|Re-raising non-deferred billing error|Your credit balance could not be verified|credit balance is too low/gi,
		) ?? []).length,
	};
}

module.exports = { realInferenceModel, readModelProviderReceipt };
