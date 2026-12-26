/**
 * The AI models of the documentation: how strong they are, how many words they write for 1 euro, and where the
 * text goes. Level, price and servers come from backend/providers, the order of the servers from server_policy.py.
 * Everything is counted from backend/providers and shared/config/pricing.yml. Shown are the models a
 * person can choose on openmates.org: not retired in the app, and with a server that works there.
 * docs-live-servers.json is a copy of that public health list; the app treats an unknown server as working.
 *   node scripts/docs-models.mjs --refresh   copies the health list again
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { readModels, tariff } from './docs-numbers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const SERVERS_FILE = path.join(HERE, 'docs-live-servers.json');
const HEALTH = 'https://api.openmates.org/v1/health';

/** The usual rule of thumb for English. */
const WORDS_PER_TOKEN = 0.75;
/** The pack that says how many credits 1 euro is. */
const PACK = 10000;

/**
 * The only place with this choice: the newest models of each level. The others come with "Show all models".
 * Of a model in brackets the first one that works on openmates.org is shown.
 */
export const GROUPS = [
	{ level: 'max', title: 'The hardest questions', line: 'The strongest models', shown: ['claude-fable-5-2', 'gpt-6-astra'] },
	{ level: 'high', title: 'Hard questions', line: 'Strong', shown: ['claude-opus-5-6', 'gpt-6.1-sol', 'gemini-3.8-flash', 'mistral-large-4', ['zai-glm-5.3-hetzner', 'zai-glm-5.3'], 'deepseek-v4.1-flash'] },
	{ level: 'medium', title: 'Most things', line: 'Medium', shown: ['claude-sonnet-5-6', 'gpt-5.6-terra', 'gemini-3.5-flash'] },
	{ level: 'low', title: 'Quick things', line: 'Light and fast', shown: ['claude-haiku-5-5', 'gpt-6-luna', 'gemini-3.5-flash-lite'] }
];
const COUNTRIES = { US: 'USA', FR: 'France', DE: 'Germany' };
/** Who runs a server. A new one has to be named here before the documentation can be built. */
const HOSTS = { anthropic: 'Anthropic', aws_bedrock: 'Amazon', cerebras: 'Cerebras', google: 'Google', google_ai_studio: 'Google', hetzner: 'Hetzner', inception: 'Inception', mistral: 'Mistral', openai: 'OpenAI', openrouter: 'OpenRouter', together: 'Together AI' };

/** Two digits that count: 750, 26,000, 1 million, 1.4 million. */
export const rounded = (value) => (value >= 950000 ? `${(Math.round(value / 1e5) / 10).toLocaleString('en-US')} million` : Number(value.toPrecision(2)).toLocaleString('en-US'));

function creditsPerEuro(root) {
	const pack = parse(fs.readFileSync(path.join(root, 'shared/config/pricing.yml'), 'utf8')).pricingTiers.find((tier) => tier.credits === PACK);
	if (!pack) throw new Error(`pricing.yml has no pack of ${PACK} credits`);
	return pack.credits / pack.price.eur;
}

/** "26,000": the words a model writes for 1 euro, from the tokens it writes for 1 credit. */
export const wordsFor = (tokens, root = ROOT) => rounded(creditsPerEuro(root) * tokens * WORDS_PER_TOKEN);

/** The rule of the app's model list (aiModelDisplay.ts): an old model stays for a year, unless its maker ends it. */
function offered(model, today) {
	if (!model.legacy_model) return true;
	const end = model.api_retirement_date && String(model.api_retirement_date);
	const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
	return String(model.release_date) >= yearAgo && (!end || end > today);
}

function policy(root) {
	const source = fs.readFileSync(path.join(root, 'backend/shared/python_utils/server_policy.py'), 'utf8');
	const codes = (name) => {
		const list = source.match(new RegExp(`^${name} = frozenset\\(\\{([^}]+)\\}\\)`, 'm'))?.[1];
		if (!list) throw new Error(`server_policy.py no longer has ${name}`);
		return new Set([...list.matchAll(/"([A-Z]{2})"/g)].map((match) => match[1]));
	};
	return { blocked: codes('BLOCKED_COUNTRIES'), eu: codes('EU_COUNTRIES') };
}

/**
 * The servers a text can go to, in the order of the setting "Prefer EU servers", as in llm_utils.py. A model with
 * an address at OpenRouter also has that one as its last way, even when its list of servers does not say so.
 * Without a fixed host OpenRouter passes the text on to one of many, so `open` says that the country is not certain.
 */
export function routes(model, rules) {
	const list = (model.servers ?? []).filter((server) => !rules.blocked.has(server.country));
	const ordered = [...list.filter((server) => rules.eu.has(server.country)), ...list.filter((server) => !rules.eu.has(server.country))];
	if (model.external_ids?.openrouter && !ordered.some((server) => server.id === 'openrouter')) ordered.push({ id: 'openrouter', country: 'US' });
	return ordered.map(({ id, country }) => {
		if (!HOSTS[id] || !COUNTRIES[country]) throw new Error(`docs-models.mjs does not know the server ${id} in ${country} of ${model.id}`);
		return { id, host: HOSTS[id], country, open: id === 'openrouter' && !model.provider_overrides?.only };
	});
}

/** The address of a company's own policy, from the list our privacy policy uses. None is known: no link. */
const POLICY = { aws_bedrock: 'aws', google_ai_studio: 'google' };
function policyOf(id, root) {
	const source = fs.readFileSync(path.join(root, 'frontend/packages/public-site/src/legal/privacyPolicyLinks.ts'), 'utf8');
	return source.match(new RegExp(`^\\s+${POLICY[id] ?? id}:\\s*"(https://[^"]+)"`, 'm'))?.[1];
}

const flag = (country) => String.fromCodePoint(...[...country].map((letter) => 0x1f1a5 + letter.charCodeAt(0)));

/** "Processed by Mistral. DeepSeek made the model, but does not get your text. If France does not answer: USA" */
function processed(ways, maker, fromBlocked) {
	const [first, ...others] = ways;
	const parts = [`Processed by ${first.open ? 'a host that OpenRouter picks' : first.host}`];
	if (!ways.some((way) => way.host === maker) && (fromBlocked || !ways.some((way) => way.open))) parts.push(`${maker} made the model, but does not get your text`);
	const next = [...new Set(others.filter((way) => way.open || way.country !== first.country || way.host !== first.host).map((way) => (way.open ? 'a host that OpenRouter picks' : way.country === first.country ? way.host : COUNTRIES[way.country])))];
	if (next.length) parts.push(`If ${others.some((way) => !way.open && way.country !== first.country) ? COUNTRIES[first.country] : first.host} does not answer: ${next.join(', then ')}`);
	return parts.join('. ');
}

export function buildModels(root = ROOT, today = new Date().toISOString().slice(0, 10)) {
	const works = JSON.parse(fs.readFileSync(SERVERS_FILE, 'utf8'));
	const rules = policy(root);
	const usable = readModels(root).filter((model) => model.for_app_skill === 'ai.ask' && offered(model, today) && (model.servers ?? []).some((server) => works[server.id] !== false));
	const shown = GROUPS.map((group) => group.shown.map((entry) => [entry].flat().find((id) => usable.some((model) => model.id === id)) ?? [entry].flat()[0]));
	const missing = shown.flat().filter((id) => !usable.some((model) => model.id === id));
	if (missing.length) throw new Error(`docs-models.mjs shows models nobody can choose on openmates.org: ${missing.join(', ')}`);
	return usable
		.map((model) => {
			const { input, output } = tariff(model, today).tokens;
			const group = GROUPS.findIndex((entry) => entry.level === model.capability_level);
			if (group < 0) throw new Error(`${model.id} has no known capability_level`);
			const ways = routes(model, rules);
			const maker = model.provider.replace(/ AI$/, '');
			return {
				id: model.id, name: model.name, logo: model.provider_file, group, level: model.capability_level, current: shown[group].includes(model.id),
				flag: ways[0].open ? '🌐' : flag(ways[0].country), country: ways[0].open ? 'No fixed country' : COUNTRIES[ways[0].country], eu: ways.every((way) => rules.eu.has(way.country) && !way.open),
				goes: processed(ways, maker, rules.blocked.has(model.country_origin)),
				host: ways[0].host, policy: policyOf(ways[0].id, root),
				writes: wordsFor(output.per_credit_unit, root),
				tokens: { read: input.per_credit_unit.toLocaleString('en-US'), write: output.per_credit_unit.toLocaleString('en-US') },
				order: shown[group].includes(model.id) ? shown[group].indexOf(model.id) : 100 + output.per_credit_unit
			};
		})
		.sort((a, b) => a.group - b.group || a.order - b.order || a.name.localeCompare(b.name));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	if (process.argv.includes('--refresh')) {
		const { providers } = await (await fetch(HEALTH)).json();
		fs.writeFileSync(SERVERS_FILE, `${JSON.stringify(Object.fromEntries(Object.keys(providers).sort().map((id) => [id, providers[id].status === 'healthy'])), null, '\t')}\n`);
	}
	for (const model of buildModels()) console.log(GROUPS[model.group].title, '|', model.current ? '*' : ' ', model.name, '|', model.flag, model.country, model.eu ? 'only EU' : '', '|', model.goes, '|', model.writes, 'words |', model.tokens.read, model.tokens.write);
}
