/**
 * Catalog of the apps and skills, used by docs-apps.mjs and docs-numbers.mjs.
 * Read at build time from backend/apps/<app>/app.yml, the English texts of the i18n sources and the
 * pydantic request/response models of each skill. Nothing is typed by hand: counts are computed.
 * "free" repeats backend/shared/python_utils/anonymous_skill_policy.py is_anonymous_inline_skill.
 * Output: static/generated/catalog.json. Run directly: node scripts/catalog.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../../../..');

// The same lists as anonymous_skill_policy.py and connected_account_registry.py.
const ACCOUNT_STATE_APPS = new Set(['calendar', 'finance', 'mail', 'plans', 'projects', 'reminder', 'tasks', 'workflows']);
const BACKGROUND_OR_FILE = new Set([
	'audio.generate', 'audio.speak', 'audio.transcribe', 'code.run', 'code.image_to_html', 'design.embroidery',
	'images.generate', 'images.generate_draft', 'images.vectorize', 'images.modify', 'models3d.generate', 'music.generate',
	'social_media.search', 'social_media.get-posts', 'videos.generate', 'videos.get_transcript', 'weather.rain_radar', 'web.read'
]);
const WRITE_WORDS = /^(create|update|delete|send|set|add|remove|generate|modify|run|speak|transcribe|vectorize|publish|post)/;

function readYaml(file) {
	return parse(fs.readFileSync(file, 'utf8'));
}

/** Connected-account skills, read from the registry source so that the list never drifts. */
function connectedSkills(root) {
	const file = path.join(root, 'backend/shared/python_utils/connected_account_registry.py');
	const found = new Set();
	if (!fs.existsSync(file)) return found;
	for (const match of fs.readFileSync(file, 'utf8').matchAll(/\("([\w-]+)",\s*"([\w-]+)"\):\s*ConnectedAccountSkillConfig\(/g)) found.add(`${match[1]}.${match[2]}`);
	return found;
}

/** Same decision as is_anonymous_inline_skill; returns {free, reason}. */
export function anonymousDecision(appId, skill, connected) {
	const key = `${appId}.${skill.id}`;
	if (skill.anonymous_access !== 'inline') return { free: false, reason: 'This skill is not offered without an account.' };
	if (skill.internal === true) return { free: false, reason: 'This skill is internal.' };
	if (ACCOUNT_STATE_APPS.has(appId)) return { free: false, reason: 'It works on your own data, so it needs your account.' };
	if (BACKGROUND_OR_FILE.has(key)) return { free: false, reason: 'It runs in the background or on files, so it needs your account.' };
	if (connected.has(key)) return { free: false, reason: 'It needs a connected account.' };
	if (skill.api_config?.expose_post === false) return { free: false, reason: 'It is not offered over the REST interface.' };
	return { free: true, reason: null };
}

function price(pricing) {
	if (!pricing || typeof pricing !== 'object') return null;
	if (typeof pricing.fixed === 'number') return { credits: pricing.fixed, unit: 'request' };
	if (pricing.per_unit?.credits !== undefined) return { credits: pricing.per_unit.credits, unit: pricing.per_unit.unit_name ?? 'unit' };
	if (typeof pricing.per_minute === 'number') return { credits: pricing.per_minute, unit: 'minute' };
	if (typeof pricing.per_second === 'number') return { credits: pricing.per_second, unit: 'second' };
	return null;
}

/** Fields of a pydantic class, read from the source text; null when it cannot be read. */
export function pydanticFields(source, className) {
	const start = source.search(new RegExp(`^class ${className}\\(`, 'm'));
	if (start < 0) return null;
	const rest = source.slice(start).split('\n').slice(1);
	const body = [];
	for (const line of rest) {
		if (line.trim() && !line.startsWith(' ') && !line.startsWith('\t')) break;
		body.push(line);
	}
	const fields = [];
	for (let index = 0; index < body.length; index++) {
		const head = body[index].match(/^ {4}(\w+):\s*([^=]+?)\s*(?:=\s*(.*))?$/);
		if (!head || head[1] === 'model_config') continue;
		let tail = head[3] ?? '';
		let depth = [...tail].filter((c) => c === '(').length - [...tail].filter((c) => c === ')').length;
		while (depth > 0 && index + 1 < body.length) {
			const next = body[++index].trim();
			tail += ` ${next}`;
			depth += [...next].filter((c) => c === '(').length - [...next].filter((c) => c === ')').length;
		}
		const describe = tail.match(/description=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/);
		const fieldCall = tail.startsWith('Field(');
		const given = fieldCall ? tail.match(/default=([^,)]+)/)?.[1] : head[3] === undefined ? undefined : tail;
		const factory = fieldCall && /default_factory/.test(tail);
		fields.push({
			name: head[1],
			type: head[2].trim(),
			required: head[3] === undefined || (fieldCall && !given && !factory && !/default/.test(tail)),
			default: given === undefined || /^(Field|\.\.\.)/.test(given) ? null : given.trim(),
			description: (describe?.[1] ?? describe?.[2] ?? null)
		});
	}
	return fields;
}

function models(root, classPath, skillId) {
	const none = { request: null, response: null, source: null };
	if (!classPath) return none;
	const clean = classPath.trim();
	const file = `${clean.split('.').slice(0, -1).join('/')}.py`;
	const full = path.join(root, file);
	if (!fs.existsSync(full)) {
		// The AI app names its class from inside backend/apps, so its path starts one step later.
		const inApps = `backend/apps/${file}`;
		return { ...none, source: fs.existsSync(path.join(root, inApps)) ? inApps : null };
	}
	const source = fs.readFileSync(full, 'utf8');
	const names = [...source.matchAll(/^class (\w+)\((?:\w+\.)?BaseModel\)/gm)].map((m) => m[1]);
	const pick = (suffix) => {
		const all = names.filter((name) => name.endsWith(suffix));
		const word = skillId.replace(/[-_]/g, '').toLowerCase();
		return all.find((name) => name.toLowerCase().includes(word)) ?? all[0] ?? null;
	};
	const pack = (name) => (name ? { name, fields: pydanticFields(source, name) } : null);
	return { request: pack(pick('Request')), response: pack(pick('Response')), source: file };
}

/** A value for a form field when nothing better is declared: the declared example or default, else null. */
function exampleValue(property) {
	if (property.example !== undefined) return property.example;
	if (Array.isArray(property.examples) && property.examples.length) return property.examples[0];
	if (property.default !== undefined) return property.default;
	if (Array.isArray(property.enum) && property.enum.length) return property.enum[0];
	return undefined;
}

/** Synthetic request bodies for the skills that run without an account; checked against the live API. */
export const EXAMPLES = {
	'business.company_financials': { companies: ['Apple Inc.'], period: 'latest_annual', metric_group: 'summary', years: 3 },
	'code.search_repos': { requests: [{ query: 'markdown parser' }] },
	'code.get_docs': { library: 'svelte', question: 'How do I declare state?' },
	'design.search_icons': { requests: [{ query: 'arrow' }] },
	'events.search': { requests: [{ query: 'encryption' }] },
	'jobs.search': { requests: [{ query: 'software engineer', location: 'Stockholm' }] },
	'maps.search': { requests: [{ query: 'cafe in Hamburg' }] },
	'math.calculate': { expression: '2^10 + 3', mode: 'auto', precision: 15 },
	'news.search': { requests: [{ query: 'solar energy' }] },
	'nutrition.search_recipes': { requests: [{ query: 'pasta' }] },
	'openmates.get-docs': { url: 'https://openmates.org/docs' },
	'videos.search': { requests: [{ query: 'sourdough bread' }] },
	'weather.forecast': { location: 'Hamburg', days: 3 },
	'web.search': { requests: [{ query: 'open source AI assistant' }] }
};

function exampleBody(schema) {
	const properties = schema?.properties ?? {};
	const required = new Set(schema?.required ?? []);
	const body = {};
	for (const [name, property] of Object.entries(properties)) {
		if (property['x-ui']?.hidden) continue;
		if (!required.has(name) && property['x-ui']?.basic !== true) continue;
		const value = exampleValue(property);
		if (value !== undefined) body[name] = value;
	}
	return body;
}

function loadTexts(root) {
	const dir = path.join(root, 'frontend/packages/ui/src/i18n/sources');
	const data = {};
	for (const name of fs.readdirSync(dir, { recursive: true }).filter((file) => String(file).endsWith('.yml') && !String(file).startsWith('example_chats'))) {
		const parsed = readYaml(path.join(dir, String(name)));
		if (!parsed || typeof parsed !== 'object') continue;
		Object.assign(data, parsed);
		const skillFile = String(name).match(/^app_skills[\\/](\w+?)(?:_app)?\.yml$/);
		if (skillFile) for (const [key, value] of Object.entries(parsed)) data[`app_skills.${skillFile[1]}.${key}`] = data[`${skillFile[1]}.${key}`] = value;
	}
	const own = readYaml(path.join(dir, 'apps.yml'));
	return (key) => {
		const bare = String(key ?? '').replace(/^apps\./, '');
		return own[bare]?.en ?? data[bare]?.en ?? data[`apps.${bare}`]?.en ?? data[bare.replace('.', '.skills.')]?.en ?? null;
	};
}

function commit(root) {
	try {
		return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
	} catch {
		return null;
	}
}

export function buildCatalog({ root = DEFAULT_ROOT, write = true } = {}) {
	const english = loadTexts(root);
	const connected = connectedSkills(root);
	const apps = [];
	for (const entry of fs.readdirSync(path.join(root, 'backend/apps'), { withFileTypes: true })) {
		const file = path.join(root, 'backend/apps', entry.name, 'app.yml');
		if (!entry.isDirectory() || !fs.existsSync(file)) continue;
		const app = readYaml(file);
		if (!app || app.internal === true) continue;
		const id = app.id ?? entry.name;
		const skills = [];
		for (const skill of app.skills ?? []) {
			if (skill.internal === true) continue;
			const { free, reason } = anonymousDecision(id, skill, connected);
			const schema = skill.tool_schema ?? null;
			const parsed = models(root, skill.class_path, skill.id);
			skills.push({
				id: skill.id,
				name: english(skill.name_translation_key) ?? skill.id,
				what: english(skill.description_translation_key),
				start: english(`${skill.name_translation_key}.start`),
				questions: [1, 2, 3].map((n) => english(`${skill.name_translation_key}.how_to_use.${n}`)).filter(Boolean).map((words) => words.replaceAll('**', '')),
				free,
				needsAccount: reason,
				effect: free ? 'read' : WRITE_WORDS.test(skill.id) || ACCOUNT_STATE_APPS.has(id) ? 'write' : null,
				price: price(skill.pricing),
				schema,
				example: EXAMPLES[`${id}.${skill.id}`] ?? (schema ? exampleBody(schema) : null),
				response: skill.sdk_output_schema ?? skill.output_schema ?? parsed.response,
				requestModel: parsed.request,
				source: parsed.source,
				previewComponent: (app.embed_types ?? []).find((type) => type.skill_id === skill.id)?.preview_component ?? null
			});
		}
		if (!skills.length) continue;
		const icon = String(app.icon_image ?? '').trim().replace(/\.svg$/, '');
		apps.push({ id, name: english(app.name_translation_key) ?? id, icon, what: english(app.description_translation_key), category: app.category ?? null, free: skills.some((s) => s.free), skills });
	}
	apps.sort((a, b) => Number(b.free) - Number(a.free) || a.name.localeCompare(b.name));
	const all = apps.flatMap((app) => app.skills);
	const catalog = { commit: commit(root), counts: { apps: apps.length, skills: all.length, free: all.filter((s) => s.free).length }, apps };
	if (write) {
		const out = path.join(root, 'frontend/apps/web_app/static/generated/catalog.json');
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, JSON.stringify(catalog));
	}
	return catalog;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const { counts } = buildCatalog();
	console.log(`Catalog: ${counts.apps} apps, ${counts.skills} skills, ${counts.free} free`);
}
