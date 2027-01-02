/** What the documentation may list: only skills and models that really work on openmates.org. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { buildApps, listed } from '../../../scripts/docs-apps.mjs';
import { buildModels, GROUPS, routes, wordsFor, rounded } from '../../../scripts/docs-models.mjs';
import { readModels } from '../../../scripts/docs-numbers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..');
const offers = (companies: string[] = []) => ({ companies, models: [] });

// contract-test: supporting surface=gui.web assertions=online-docs.apps.directory
test('a skill is listed only when it needs no provider or one of its providers works', () => {
	assert.equal(listed({ id: 'calculate' }, offers()), true);
	assert.equal(listed({ providers: [{ name: 'Brave' }] }, offers(['Brave Search'])), true);
	assert.equal(listed({ providers: [{ name: 'Brave' }] }, offers()), false);
	assert.equal(listed({ provider_required: true, providers: [] }, offers()), false);
	assert.equal(listed({ internal: true }, offers()), false);
	assert.equal(listed({ default_enabled: false }, offers()), false);
	assert.equal(listed({ id: 'calculate' }, undefined), false);
});

// contract-test: supporting surface=gui.web assertions=online-docs.apps.directory
test('the directory holds to it, and an app without a skill is not there', () => {
	const apps = buildApps();
	assert.ok(apps.length > 15);
	for (const app of apps) {
		assert.ok(app.skills.length, `${app.id} has no skill`);
		const config = parse(fs.readFileSync(path.join(ROOT, `backend/apps/${app.id}/app.yml`), 'utf8'));
		for (const skill of app.skills) {
			const source = config.skills.find((entry: { id: string }) => entry.id === skill.id);
			assert.ok(source.internal !== true && source.default_enabled !== false, `${app.id}.${skill.id}`);
			assert.ok(skill.source && fs.existsSync(path.join(ROOT, skill.source)), `${app.id}.${skill.id} links to code that does not exist`);
			if (source.provider_required === true || source.providers?.length) assert.ok(skill.companies.length, `${app.id}.${skill.id} names nobody who does it`);
		}
	}
});

// contract-test: supporting surface=gui.web assertions=online-docs.models.words-for-a-euro
test('every chosen model can be chosen on openmates.org and stands in the group of its level', () => {
	const models = buildModels();
	for (const [index, group] of GROUPS.entries()) {
		const chosen = models.filter((model) => model.current && model.group === index).map((model) => model.id);
		assert.equal(chosen.length, group.shown.length);
		chosen.forEach((id, at) => assert.ok([group.shown[at]].flat().includes(id), id));
	}
});

// contract-test: supporting surface=gui.web assertions=online-docs.models.where-text-goes
test('level, country and the servers that step in follow the provider files', () => {
	const sources = new Map(readModels(ROOT).map((model) => [model.id, model]));
	const EU = ['DE', 'FR'];
	for (const model of buildModels()) {
		const source = sources.get(model.id);
		assert.equal(model.level, source.capability_level, model.id);
		assert.equal(GROUPS[model.group].level, source.capability_level, model.id);
		const servers = source.servers.map((server: { id: string; country: string }) => server.country);
		assert.ok(!/China/.test(model.country + model.goes), model.id);
		const passedOn = source.external_ids?.openrouter || source.servers.some((server: { id: string; country: string }) => server.id === 'openrouter');
		assert.equal(model.eu, servers.every((country: string) => EU.includes(country)) && !passedOn, model.id);
		if (servers.some((country: string) => EU.includes(country))) assert.ok(['Germany', 'France'].includes(model.country), model.id);
		if (servers.some((country: string) => EU.includes(country)) && servers.includes('US') && source.servers.every((server: { id: string; country: string }) => server.id !== 'openrouter')) assert.match(model.goes, /does not answer: .*USA/, model.id);
	}
});

// contract-test: supporting surface=gui.web assertions=online-docs.models.where-text-goes
test('a server in China is never used, and a way that is not in the list is still named', () => {
	const rules = { blocked: new Set(['CN']), eu: new Set(['FR']) };
	const ways = routes({ id: 'x', external_ids: { openrouter: 'a/x' }, servers: [{ id: 'together', country: 'US' }, { id: 'google', country: 'CN' }, { id: 'mistral', country: 'FR' }] }, rules);
	assert.deepEqual(ways.map((way) => [way.id, way.open]), [['mistral', false], ['together', false], ['openrouter', true]]);
	assert.throws(() => routes({ id: 'x', servers: [{ id: 'unknown', country: 'US' }] }, rules), /does not know the server/);
});

// contract-test: supporting surface=gui.web assertions=online-docs.models.words-for-a-euro
test('words for 1 euro: 1,000 credits, 0.75 words a token, two digits that count', () => {
	assert.equal(wordsFor(35), '26,000');
	assert.equal(rounded(949999), '950,000');
	assert.equal(rounded(950000), '1 million');
	assert.equal(rounded(1428750), '1.4 million');
});

// contract-test: supporting surface=gui.web assertions=online-docs.directory.try-a-skill
test('every listed skill has the beginning of a message, in every language', () => {
	const languages = ['en', 'de', 'zh', 'es', 'fr', 'pt', 'ru', 'ja', 'ko', 'it', 'tr', 'vi', 'id', 'pl', 'nl', 'ar', 'hi', 'th', 'cs', 'sv', 'he'];
	for (const app of buildApps()) {
		const config = parse(fs.readFileSync(path.join(ROOT, `backend/apps/${app.id}/app.yml`), 'utf8'));
		const texts = parse(fs.readFileSync(path.join(ROOT, `frontend/packages/ui/src/i18n/sources/app_skills/${app.id}.yml`), 'utf8'));
		for (const skill of app.skills) {
			assert.ok(skill.start && !/[.!]$/.test(skill.start), `${app.id}.${skill.id} has no open beginning`);
			const key = config.skills.find((entry: { id: string }) => entry.id === skill.id).name_translation_key.replace(/^app_skills\./, '').split('.').slice(1).join('.');
			for (const language of languages) assert.ok(texts[`${key}.start`]?.[language], `${app.id}.${skill.id} ${language}`);
		}
	}
});
