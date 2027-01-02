// contract-test-file: tooling
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast } from './colourMath';
import { COLOUR_STYLES, coloursFor, paint, type Colours } from './colours';
import { FAMILIES, FAMILY_NAMES, FAMILY_ROLES, familyOf, familyRoleOf, variedRole } from './families';
import { fit, linesOf, settled, shorten, wide, words } from './fitText';
import { TEMPLATES, templateOf } from './registry';
import { lanesOf } from './timetableLanes';
import type { InfoPicture } from './types';

const theme = (name: string) => {
	const found = templateOf(name)?.theme;
	if (!found) throw new Error(`no template ${name}`);
	return found;
};
const value = (painted: string, name: string) => new RegExp(`--${name}:(#[0-9a-f]{6})`).exec(painted)?.[1] ?? '';

describe('templates', () => {
	const drawings = Object.keys(import.meta.glob('./templates/*.svelte')).map((path) => path.toLowerCase());
	const examples = import.meta.glob<Record<string, InfoPicture>>('./templates/*.examples.ts', { eager: true });
	it.each(TEMPLATES.map((template) => template.name))('%s has a drawing and examples with easy and with long words', (name) => {
		expect(drawings).toContain(`./templates/${name}.svelte`);
		const own = Object.values(examples).filter((file) => file.normal?.template === name);
		expect(own).toHaveLength(1);
		expect(own[0].hard?.template).toBe(name);
	});
	it('has no two templates of one name or for the same results', () => {
		const names = TEMPLATES.map((template) => template.name);
		const results = TEMPLATES.flatMap((template) => template.results ?? []);
		expect(new Set(names).size).toBe(names.length);
		expect(new Set(results).size).toBe(results.length);
	});
});

/** The styles of the timeline page reach into everything on it: a class of the same name would move the words of a picture. */
describe('class names', () => {
	const lib = join(__dirname, '../..');
	const files = (from: string, end: string) =>
		readdirSync(from, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith(end)).map((file) => ({ file, text: readFileSync(join(from, file), 'utf8') }));
	const page = files(lib, '.css').map(({ text }) => text.replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
	const taken = new Set([...page.matchAll(/([^{}]+)\{/g)].flatMap(([, selector]) => [...selector.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(([, name]) => name)));
	it('knows the names of the page', () => expect(taken).toContain('hero'));
	it.each(files(__dirname, '.svelte').filter(({ file }) => file !== 'Gallery.svelte'))('$file uses none that the page uses', ({ text }) => {
		const used = [...text.matchAll(/class="([^"]*)"/g)].flatMap(([, names]) => names.replace(/\{[^}]*\}/g, ' ').split(/\s+/));
		used.push(...[...text.matchAll(/class:([\w-]+)/g)].map(([, name]) => name));
		expect(used.filter((name) => taken.has(name))).toEqual([]);
	});
});

/** Every text role on every ground it can stand on. */
function readable(colours: Colours, name: string): void {
	for (const [role, tone] of Object.entries(colours))
		for (const ground of ['bg', 'second'] as const) {
			const painted = paint(tone, ground);
			const where = `${name} ${role} ${ground}`;
			const bg = value(painted, 'bg');
			expect(contrast(value(painted, 'ink'), bg), `${where} ink`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(value(painted, 'ink'), value(painted, 'field')), `${where} ink on field`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(value(painted, 'strong'), bg), `${where} strong`).toBeGreaterThanOrEqual(4.4);
			expect(contrast(value(painted, 'on'), value(painted, 'strong')), `${where} on strong`).toBeGreaterThanOrEqual(4.5);
		}
}

describe('colours of a project', () => {
	it('keeps every text readable in all families, on every ground, in every style', () => {
		for (const template of TEMPLATES)
			for (const family of FAMILY_NAMES)
				for (const ground of FAMILY_ROLES)
					for (const style of COLOUR_STYLES)
						readable(coloursFor(template.theme, style, 226, { family, ground }), `${template.name} ${family} ${ground} ${style}`);
	});
	it('has the exact colour of the family as its ground, and only colours of the family around it', () => {
		for (const family of FAMILY_NAMES)
			for (const ground of FAMILY_ROLES) {
				const colours = coloursFor(theme('recipe'), 'colourful', 226, { family, ground });
				expect(colours.main.bg).toBe(FAMILIES[family][ground]);
				for (const tone of Object.values(colours)) expect(Object.values(FAMILIES[family])).toContain(tone.bg);
				expect(colours.contrast.bg).not.toBe(colours.main.bg);
			}
	});
	it('is quieter in the soft style, and gives way to one colour and simple', () => {
		const project = { family: 'berry', ground: 'dark' } as const;
		const flight = theme('flight');
		expect(coloursFor(flight, 'soft', 226, project)).not.toEqual(coloursFor(flight, 'colourful', 226, project));
		expect(coloursFor(flight, 'soft', 226, project)).not.toEqual(coloursFor(flight, 'soft'));
		for (const style of ['one', 'simple'] as const) expect(coloursFor(flight, style, 226, project)).toEqual(coloursFor(flight, style, 226));
	});
	it('ignores everything but the known words', () => {
		expect(familyOf('teal')).toBe('teal');
		for (const other of ['default', 'Teal', '#0d7a75', 'constructor', '', undefined, null, 3]) expect(familyOf(other)).toBeUndefined();
		expect(familyRoleOf('dark')).toBe('dark');
		for (const other of ['#5a1733', 'red', 'toString', '', undefined, {}]) expect(familyRoleOf(other)).toBeUndefined();
	});
	it('varies the ground from picture to picture and keeps it for one', () => {
		const grounds = Array.from({ length: 60 }, (_, i) => variedRole(`result-${i}`));
		expect(new Set(grounds)).toEqual(new Set(['light', 'dark', 'bright']));
		for (const ground of new Set(grounds)) expect(grounds.filter((g) => g === ground).length).toBeGreaterThan(8);
		expect(variedRole('result-1')).toBe(grounds[1]);
	});
});

describe('colours of the pictures', () => {
	it('keeps every text readable in every style and tone', () => {
		for (const template of TEMPLATES)
			for (const style of COLOUR_STYLES)
				for (const hue of style === 'one' ? [0, 60, 120, 180, 226, 300] : [226])
					readable(coloursFor(template.theme, style, hue), `${template.name} ${style} ${hue}`);
	});

	it('ends its list of variables, so that a template can add its own', () => {
		expect(paint(coloursFor(theme('flight')).main)).toMatch(/;$/);
	});

	it('is black, white and grey in the simple style', () => {
		for (const tone of Object.values(coloursFor(theme('timetable'), 'simple')))
			for (const color of Object.values(tone)) {
				const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
				expect(Math.max(r, g, b) - Math.min(r, g, b), color).toBeLessThanOrEqual(14);
			}
	});

	it('changes with the style, without the data', () => {
		expect(coloursFor(theme('flight'), 'soft')).not.toEqual(coloursFor(theme('flight')));
		expect(coloursFor(theme('flight'), 'one', 10)).not.toEqual(coloursFor(theme('flight'), 'one', 200));
	});
});

describe('text sizes', () => {
	it('keeps short words large and makes long ones smaller', () => {
		expect(fit('10:00', 56, 180)).toBe(56);
		expect(fit('Donaudampfschifffahrt', 56, 180)).toBeLessThan(20);
		expect(linesOf('one two three four', 40, 180)).toBeGreaterThan(1);
	});
	it('does not go below the smallest readable size for a long text', () => {
		expect(fit('word '.repeat(80), 40, 100, 2, 14)).toBe(14);
	});
	it('ends a text without room after a whole word', () => {
		const title = 'Kartoffel-Zucchini-Auflauf mit Schafskäse und Kräuterkruste';
		expect(shorten(title, 14, 100, 2)).toBe('Kartoffel-Zucchini…');
		expect(shorten(title, 14, 200, 2)).toBe('Kartoffel-Zucchini-Auflauf mit Schafskäse…');
		expect(shorten('Soup', 14, 100, 2)).toBe('Soup');
	});
	it('takes the first setting that holds the whole text', () => {
		const title = 'Green Chopped Spinach Salad with Chickpeas';
		expect(settled('Soup', 95, [14.5, 2, 12.5], [15, 3, 11])).toEqual({ text: 'Soup', size: 14.5, lines: 2 });
		expect(settled(title, 95, [14.5, 2, 12.5], [15, 4, 11])).toMatchObject({ text: title, lines: 4 });
		expect(settled(title, 40, [14.5, 1, 12.5], [12, 2, 11]).text).toMatch(/…$/);
	});
	it('goes below it rather than break a word', () => {
		const long = 'Donaudampfschifffahrtsgesellschaftskapitän';
		for (const size of [fit(long, 40, 120, 2, 14), words(`Der ${long} kommt`, 18, 120)]) {
			expect(size).toBeLessThan(14);
			expect(wide(long) * size * 0.6).toBeLessThanOrEqual(120);
		}
		// A hyphen that is written in a word may end a line, so such a word stays large.
		expect(fit('Kartoffel-Zucchini-Auflauf', 20, 120, 3, 12)).toBeGreaterThan(14);
		expect(fit('6–8', 62, 232)).toBe(62);
		expect(words('a long line of short words that needs many lines', 18, 120)).toBe(18);
	});
});

describe('lanes of a timetable', () => {
	it('puts overlapping parts next to each other and a lone one across', () => {
		const lanes = lanesOf([
			{ start: '10:00', end: '10:30' },
			{ start: '10:30', end: '11:30' },
			{ start: '10:40', end: '11:20' }
		]);
		expect(lanes?.slots.map(({ lane, lanes: n }) => [lane, n])).toEqual([[0, 1], [0, 2], [1, 2]]);
		expect(lanes?.start).toBe(600);
	});
	it('draws no chart when an end is not known, over several days, or when too many overlap', () => {
		expect(lanesOf([{ start: '10:00' }, { start: '11:00', end: '12:00' }])).toBeUndefined();
		expect(lanesOf([{ day: 'Mon', start: '10:00', end: '11:00' }, { day: 'Tue', start: '10:00', end: '11:00' }])).toBeUndefined();
		expect(lanesOf(Array.from({ length: 5 }, () => ({ start: '10:00', end: '11:00' })))).toBeUndefined();
	});
});
