/**
 * The model a real-inference spec uses (owner, 21 Dec): ONE setting for every test,
 * `backend/shared/testing/real_inference_models.json`, with two tiers:
 *   - `simple`:  Claude Haiku 5.5 on the Anthropic API directly (default for most specs)
 *   - `complex`: Claude Sonnet 5.6 on the Anthropic API directly (agentic and multi-step proofs)
 * The backend, CI and the E2B runner read the same file; `OPENMATES_TEST_MODELS`
 * (JSON, some or all tiers) overrides it for one run. In a real-inference CI stack the
 * backend pins these models to their host: no OpenRouter, Bedrock, Vertex or other
 * host and no fallback. A missing host fails the run.
 *
 * Every real-inference spec picks a tier and nothing else. Only specs that test one
 * named model on purpose (a Gemini chat check, an image-model check, Mercury) keep
 * their own model and do not use this helper.
 *
 * Use:
 *   const { realInferenceModel, readModelProviderReceipt } = require('./helpers/real-inference-model');
 *   const model = realInferenceModel('simple'); // or 'complex'
 *   // composer: type `@${model.query}` and pick model.displayName in the mention dropdown
 *   // CLI defaults: model.cliId; persisted reply: generated-by contains model.displayName
 *   // receipt: readModelProviderReceipt(model) after the reply, from the job's stack logs
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export type RealInferenceTier = 'simple' | 'complex';

export type RealInferenceModel = {
	tier: RealInferenceTier;
	/** Catalog provider (`backend/providers/<provider>.yml`). */
	provider: string;
	/** The one host that serves the call (server id in the catalog). */
	host: string;
	/** Human label for logs and Task notes. */
	providerLabel: string;
	/** Model id for `openmates settings ai models set-defaults`. */
	cliId: string;
	/** Text typed after `@` in the composer to find the model. */
	query: string;
	/** `@Mention` form for CLI prompts (e.g. `@Claude-Haiku-5.5`). */
	mention: string;
	/** Name the mention dropdown and the `generated-by` line show. */
	displayName: string;
	/** Matches the `generated-by` line of a reply from this model. */
	generatedBy: RegExp;
	/** Matches the model's id or name wherever a client stores it (case-insensitive). */
	idOrName: RegExp;
	/** One match per direct host call in the ai-worker/api logs. */
	directCallLog: RegExp;
};

type TierEntry = { provider: string; model: string; host: string };

const ROOT = path.resolve(__dirname, '../../../../..');
const CONFIG = path.join(ROOT, 'backend/shared/testing/real_inference_models.json');

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Log line of one direct call, per host. A new host needs its log line here. An answer that the server
 * prepared while it still checked the question has its own line, with the host that really wrote it.
 */
const HOST_CALL_LOG: Record<string, (model: string) => RegExp> = {
	anthropic: (model) => new RegExp(`Anthropic Direct API \\((?:[\\w-]+/)?${escape(model)}\\): Attempting chat completion|Prepared typed answer used host=anthropic model=${escape(model)}\\b`, 'g'),
	google_ai_studio: (model) => new RegExp(`(?:Google stream response policy|Prepared typed answer used) host=google_ai_studio model=${escape(model)}\\b`, 'g'),
};

function tierEntry(tier: RealInferenceTier): TierEntry {
	const file = JSON.parse(readFileSync(CONFIG, 'utf8')) as Record<string, TierEntry>;
	const override = (process.env.OPENMATES_TEST_MODELS || '').trim();
	const tiers = override ? { ...file, ...(JSON.parse(override) as Record<string, TierEntry>) } : file;
	const entry = tiers[tier];
	if (!entry?.provider || !entry.model || !entry.host) {
		throw new Error(`Test model tier '${tier}' needs provider, model and host (${CONFIG}).`);
	}
	return entry;
}

/** The model of one tier; the catalog supplies its names and proves the host exists. */
function realInferenceModel(tier: RealInferenceTier): RealInferenceModel {
	if (tier !== 'simple' && tier !== 'complex') {
		throw new Error(`Real-inference tier must be 'simple' or 'complex', not ${String(tier)}.`);
	}
	const entry = tierEntry(tier);
	const catalog = parse(readFileSync(path.join(ROOT, `backend/providers/${entry.provider}.yml`), 'utf8')) as {
		models: { id: string; name: string; servers?: { id: string; name?: string }[] }[];
	};
	const model = catalog.models.find((item) => item.id === entry.model);
	const server = model?.servers?.find((item) => item.id === entry.host);
	if (!model || !server) {
		throw new Error(`Test model ${entry.provider}/${entry.model} has no host '${entry.host}' in the catalog.`);
	}
	const callLog = HOST_CALL_LOG[entry.host];
	if (!callLog) throw new Error(`No direct-call log pattern for host '${entry.host}' in real-inference-model.ts.`);
	return {
		tier,
		provider: entry.provider,
		host: entry.host,
		providerLabel: `${server.name || entry.host} direct`,
		cliId: `${entry.provider}/${entry.model}`,
		query: entry.model,
		mention: `@${model.name.replace(/ /g, '-')}`,
		displayName: model.name,
		generatedBy: new RegExp(escape(model.name)),
		idOrName: new RegExp(`${escape(entry.model)}|${escape(model.name)}`, 'i'),
		directCallLog: callLog(entry.model),
	};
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
	const compose = path.join(ROOT, 'test-results/ci-private/compose.json');
	const logs = execFileSync('docker', ['compose', '-f', compose, 'logs', '--no-color', 'ai-worker', 'api'], {
		cwd: ROOT, encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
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
