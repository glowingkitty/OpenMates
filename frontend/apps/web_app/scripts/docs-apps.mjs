/**
 * The data of "Apps and skills" in the documentation: every app and skill that is live, with its price,
 * its example questions and who provides the data. All of it comes from backend/apps/<app>/app.yml, the
 * translations and backend/providers. Which skills are live, and with which companies, is a copy of the
 * public list of openmates.org; the pages also ask their own server and hide what it does not offer.
 * A skill is listed only when it needs no provider, or when one of its official providers works there.
 *   node scripts/docs-apps.mjs --refresh   copies the public list of openmates.org again
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { buildCatalog } from './catalog.mjs';
import { wordsFor } from './docs-models.mjs';
import { readModels, tariff } from './docs-numbers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
export const LIVE_FILE = path.join(HERE, 'docs-live-skills.json');
const PUBLIC_LIST = 'https://api.openmates.org/v1/apps/metadata';
/** Said shorter or narrower than in the app, because of what works on openmates.org today. */
const WORDS = {
	business: { what: 'Look up companies and their figures' },
	'business.company_ownership': { what: 'Look up who runs a company in the official register of France.' },
	calendar: { what: 'Read and plan your events' },
	design: { what: 'Find icons and make embroidery files' },
	events: { what: 'Look through the programme of tech events' },
	'events.search': {
		what: 'Search the published programme of some tech events.',
		companies: ['The published programme of each event'],
		questions: ['Which talks about encryption are on tomorrow?', 'Find a workshop about soldering']
	},
	finance: { what: 'Check your accounts' },
	images: { what: 'Find, make and change pictures' },
	jobs: { what: 'Find open positions in Sweden' },
	mail: { what: 'Read and draft emails' },
	maps: { what: 'Find places near you' },
	news: { what: 'The latest news' },
	nutrition: { what: 'Find recipes' },
	weather: { what: 'Forecast and rain radar' }
};
const PLURAL = { request: 'request', search: 'search' };
const amount = (credits, unit) => {
	const words = `${credits.toLocaleString('en-US')} ${credits === 1 ? 'credit' : 'credits'}`;
	return !unit || PLURAL[unit] || unit === 'unit' ? words : `${words} a ${unit}`;
};

/** "15 credits", "4 credits a minute", or undefined when there is no single price. */
export function priceWords(pricing) {
	if (!pricing) return undefined;
	const unit = pricing.per_unit;
	const single = [
		typeof pricing.fixed === 'number' && amount(pricing.fixed),
		unit?.credits !== undefined && amount(unit.credits, unit.unit_name),
		typeof pricing.per_minute === 'number' && amount(pricing.per_minute, 'minute'),
		typeof pricing.per_second === 'number' && amount(pricing.per_second, 'second')
	].filter(Boolean);
	return single.length === 1 && !pricing.tokens ? single[0] : undefined;
}

function modelPrice(model) {
	const pricing = tariff(model);
	if (pricing?.tokens?.output) return `${wordsFor(pricing.tokens.output.per_credit_unit)} words for 1 €`;
	return priceWords(pricing);
}

/** The names of the companies behind a skill, as the provider files write them. */
function providers(root) {
	const names = new Map();
	const prices = new Map();
	for (const file of fs.readdirSync(path.join(root, 'backend/providers')).filter((name) => name.endsWith('.yml'))) {
		const provider = parse(fs.readFileSync(path.join(root, 'backend/providers', file), 'utf8'));
		names.set(file.replace('.yml', ''), provider.name);
		names.set(provider.provider_id, provider.name);
		if (provider.pricing?.per_request_credits) prices.set(file.replace('.yml', ''), { fixed: provider.pricing.per_request_credits });
	}
	const id = (entry) => (typeof entry === 'string' ? entry : entry.name);
	return {
		company: (entry) => entry.display_name ?? names.get(id(entry)) ?? names.get(id(entry).toLowerCase()) ?? id(entry),
		/** The price of a request at the provider of a skill, when the skill has none of its own. */
		request: (entries) => entries.map((entry) => prices.get(id(entry).toLowerCase().split(' ')[0])).find(Boolean)
	};
}

/** The rule of the directory for one skill of an app.yml and what the live service says about it. */
export function listed(source, live) {
	const named = source.providers ?? [];
	if (!live || source.internal === true || source.default_enabled === false) return false;
	if (!named.length) return source.provider_required !== true;
	return live.companies.length > 0;
}

export function buildApps(root = ROOT) {
	const live = JSON.parse(fs.readFileSync(LIVE_FILE, 'utf8'));
	const catalog = buildCatalog({ root, write: false });
	const models = readModels(root);
	const { company, request } = providers(root);
	const apps = [];
	for (const [id, offers] of Object.entries(live)) {
		const app = catalog.apps.find((entry) => entry.id === id);
		const config = parse(fs.readFileSync(path.join(root, 'backend/apps', id, 'app.yml'), 'utf8'));
		if (!app) continue;
		const skills = Object.keys(offers).flatMap((skillId) => {
			const skill = app.skills.find((entry) => entry.id === skillId);
			const source = config.skills.find((entry) => entry.id === skillId);
			if (!skill || !listed(source, offers[skillId])) return [];
			const own = models
				.filter((model) => model.for_app_skill === `${id}.${skillId}` && offers[skillId].models.includes(model.id))
				.map((model) => ({ name: model.name, price: modelPrice(model) }))
				.filter((model) => model.price);
			const pricing = source.pricing ?? request(source.providers ?? []);
			return [{
				id: skillId,
				name: skill.name,
				what: WORDS[`${id}.${skillId}`]?.what ?? skill.what ?? '',
				start: skill.start,
				free: skill.free,
				needsAccount: skill.needsAccount,
				price: (own.length > 1 ? 'by model' : priceWords(pricing)) ?? (own.length ? 'by model' : pricing ? 'by use' : ''),
				models: own,
				questions: WORDS[`${id}.${skillId}`]?.questions ?? skill.questions,
				companies: WORDS[`${id}.${skillId}`]?.companies ?? [...new Set(offers[skillId].companies.map((name) => company({ name })))],
				example: skill.example ?? null,
				source: skill.source
			}];
		});
		if (skills.length) apps.push({ id, icon: app.icon, name: app.name, what: WORDS[id]?.what ?? app.what ?? '', free: skills.some((skill) => skill.free), skills });
	}
	apps.sort((a, b) => a.name.localeCompare(b.name));
	return apps;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	if (process.argv.includes('--refresh')) {
		const { apps } = await (await fetch(PUBLIC_LIST)).json();
		const skillOf = (skill) => [skill.id, { companies: skill.providers.map((provider) => provider.display_name ?? provider.name), models: skill.models.map((model) => model.id) }];
		const list = Object.fromEntries(Object.keys(apps).sort().filter((id) => apps[id].skills.length).map((id) => [id, Object.fromEntries(apps[id].skills.map(skillOf))]));
		fs.writeFileSync(LIVE_FILE, `${JSON.stringify(list, null, '\t')}\n`);
	}
	for (const app of buildApps()) console.log(app.id, '|', app.icon, '|', app.name, '|', app.what, '\n   ', app.skills.map((s) => `${s.id} [${s.name}] ${s.price} ${s.models.length} ${s.questions.length}q ${s.companies}`).join('\n    '));
}
