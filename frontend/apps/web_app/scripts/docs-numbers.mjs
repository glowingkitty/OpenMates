/**
 * Fills the numbers of the documentation from the code: prices, packs, limits, the list of models.
 * They stand between `<!-- auto: name -->` and `<!-- /auto -->` in docs/**. Never type them by hand.
 *   node scripts/docs-numbers.mjs --write   writes them into the files
 *   node scripts/docs-numbers.mjs --check   says which files are behind (exit 1)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { buildCatalog } from './catalog.mjs';
import { buildModels } from './docs-models.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const number = (value) => value.toLocaleString('en-US');
const yaml = (root, file) => parse(fs.readFileSync(path.join(root, file), 'utf8'));

/** The tariff of today: a running temporary offer goes before the list price, as in model_pricing.py. */
export function tariff(model, today = new Date().toISOString().slice(0, 10)) {
	const offer = (model.temporary_prices ?? []).find((entry) => String(entry.effective_from) <= today && (!entry.expires_on || today <= String(entry.expires_on)));
	return offer?.pricing ?? model.pricing;
}

export function readModels(root) {
	const dir = path.join(root, 'backend/providers');
	return fs.readdirSync(dir).filter((name) => name.endsWith('.yml')).flatMap((name) => {
		const provider = yaml(root, `backend/providers/${name}`);
		return (provider.models ?? []).map((model) => ({ ...model, provider: provider.name, provider_file: name.replace('.yml', '') }));
	});
}

const modelRow = (model) => `- **${model.name}** ${model.flag} ${model.country} | ${model.writes} words <!-- ${model.logo} -->`;

/** The public example chats of the price page. The credits are the recorded ones of the chat. */
const EXAMPLES = [
	['private-plumber-email', 'Write to a plumber', 'mail'],
	['berlin-morning-bike-forecast', 'Can I bike tomorrow morning?', 'weather'],
	['berlin-mitte-work-friendly-restaurants', 'Restaurants to work in', 'maps'],
	['vegetarian-recipes-from-fridge-vegetables', 'Recipes from my fridge', 'nutrition'],
	['screenshot-to-html-pricing-card', 'A screenshot becomes a web page', 'coding']
];

export function exampleCredits(root, slug) {
	const source = fs.readFileSync(path.join(root, `frontend/packages/ui/src/demo_chats/data/example_chats/${slug}.ts`), 'utf8');
	const entries = source.slice(source.indexOf('usage_entries'));
	const credits = [...entries.matchAll(/"credits":\s*(\d+)/g)].map((match) => Number(match[1]));
	if (!credits.length) throw new Error(`the example chat ${slug} has no recorded credits`);
	return { sum: credits.reduce((a, b) => a + b, 0), model: source.match(/"model_name":\s*"([^"]+)"/)?.[1] ?? '' };
}

function keep(root) {
	const source = fs.readFileSync(path.join(root, 'backend/core/api/app/services/cache_config.py'), 'utf8');
	const chats = Number(source.match(/^TOP_N_MESSAGES_COUNT\b[^=]*=\s*(\d+)/m)?.[1]);
	const seconds = source.match(/^CHAT_MESSAGES_TTL\b[^=]*=\s*([\d* ]+)/m)?.[1];
	const hours = seconds ? seconds.split('*').reduce((a, b) => a * Number(b), 1) / 3600 : NaN;
	if (!chats || !hours) throw new Error('cache_config.py no longer says how many chats are kept, and for how long');
	return [`- **${chats} chats** the last ones <!-- chat -->`, `- **${hours} hours** at most <!-- time -->`];
}

export function numbers(root = ROOT) {
	const models = buildModels(root);
	const catalog = buildCatalog({ root, write: false });
	const live = JSON.parse(fs.readFileSync(path.join(root, 'frontend/apps/web_app/scripts/docs-live-skills.json'), 'utf8'));
	const free = catalog.apps.flatMap((app) => app.skills.filter((entry) => entry.free && live[app.id]?.[entry.id])).length;
	const skill = (app, id) => catalog.apps.find((entry) => entry.id === app).skills.find((entry) => entry.id === id);
	const fixed = (words, app, id, icon) => {
		const { credits } = skill(app, id).price;
		return `- **${words}** | ${number(credits)} credit${credits === 1 ? '' : 's'} <!-- ${icon} -->`;
	};
	return {
		packs: () => yaml(root, 'shared/config/pricing.yml').pricingTiers.filter((tier) => !tier.bank_transfer_only).map((tier) => `- **${number(tier.credits)} credits** | ${tier.price.eur} € <!-- coins -->`),
		models: () => models.filter((model) => ['claude-haiku-5-5', 'gemini-3.8-flash', 'claude-opus-5-6'].includes(model.id)).map(modelRow),
		'all-models': () => models.filter((model) => model.current).map(modelRow),
		fixed: () => [fixed('Weather forecast', 'weather', 'forecast', 'weather'), fixed('Read a web page', 'web', 'read', 'web'), fixed('Find places', 'maps', 'search', 'maps')],
		examples: () => EXAMPLES.map(([slug, words, icon]) => {
			const { sum, model } = exampleCredits(root, slug);
			return `- **[${words}](https://openmates.org/example/${slug})** ${model} | ${sum} credits <!-- ${icon} -->`;
		}),
		'skill-keys': () => {
			const keys = new Map();
			for (const app of catalog.apps.filter((entry) => live[entry.id])) {
				for (const source of yaml(root, `backend/apps/${app.id}/app.yml`).skills.filter((entry) => live[app.id][entry.id])) {
					for (const provider of source.providers ?? []) {
						if (provider.no_api_key) continue;
						const name = { Brave: 'Brave Search', BFL: 'Black Forest Labs', google: 'Google', openregister: 'OpenRegister', companies_house: 'Companies House', e2b: 'E2B' }[provider.name ?? provider] ?? provider.name ?? provider;
						const entry = catalog.apps.find((one) => one.id === app.id).skills.find((one) => one.id === source.id);
						keys.set(name, [...(keys.get(name) ?? []), `${app.name} (${entry.name})`]);
					}
				}
			}
			return [...keys].sort(([a], [b]) => a.localeCompare(b)).map(([name, skills]) => `- **${name}** ${skills.join(', ')} <!-- secret -->`);
		},
		free: () => [String(free)],
		'free-skills': () => [`- **${free} skills** Search, weather and more <!-- skill -->`],
		kept: () => keep(root)
	};
}

export function fill(markdown, table) {
	return markdown.replace(/<!-- number: (\w+) -->.*?<!-- \/number -->/g, (_, name) => `<!-- number: ${name} -->${table[name]()[0]}<!-- /number -->`).replace(/<!-- auto: ([\w-]+) -->\n[\s\S]*?<!-- \/auto -->/g, (_, name) => {
		if (!table[name]) throw new Error(`unknown number block "${name}"`);
		return `<!-- auto: ${name} -->\n${table[name]().join('\n')}\n<!-- /auto -->`;
	});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const table = numbers();
	const behind = [];
	const pages = ['use', 'how', 'dev', 'own'].flatMap((dir) => fs.readdirSync(path.join(ROOT, 'docs', dir)).map((name) => `docs/${dir}/${name}`));
	for (const name of [...pages, 'README.md']) {
		const file = path.join(ROOT, name);
		const now = fs.readFileSync(file, 'utf8');
		const next = fill(now, table);
		if (next === now) continue;
		behind.push(name);
		if (process.argv.includes('--write')) fs.writeFileSync(file, next);
	}
	// The picture of the page about prices shows the first example.
	const drawn = path.join(ROOT, 'frontend/apps/web_app/src/lib/docs/pictures.ts');
	const pictures = fs.readFileSync(drawn, 'utf8');
	const right = pictures.replace(/big: '\d+ credits', small: 'Write to a plumber'/, `big: '${exampleCredits(ROOT, 'private-plumber-email').sum} credits', small: 'Write to a plumber'`);
	if (right !== pictures) {
		behind.push('pictures.ts');
		if (process.argv.includes('--write')) fs.writeFileSync(drawn, right);
	}
	console.log(behind.length ? `Numbers changed: ${behind.join(', ')}` : 'All numbers are up to date');
	if (behind.length && !process.argv.includes('--write')) process.exit(1);
}
