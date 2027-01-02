// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { bandRoles } from './bandRoles';
import { COLOUR_STYLES, coloursFor } from './colours';
import { FAMILY_NAMES, FAMILY_ROLES } from './families';
import { TEMPLATES, templateOf } from './registry';
import { groundOf } from './templates/steps';

const ground = (painted: string): string => /--bg:([^;]+)/.exec(painted)?.[1] ?? '';

describe('neighbouring parts', () => {
	it('never have one colour, in all families, grounds and styles', () => {
		for (const template of TEMPLATES)
			for (const family of FAMILY_NAMES)
				for (const role of FAMILY_ROLES)
					for (const style of COLOUR_STYLES) {
						const colours = coloursFor(template.theme, style, undefined, { family, ground: role });
						for (const from of [-1, 0, 1, 2, 3]) {
							const shown = [colours.main.bg, ...bandRoles(colours, 6, from, colours.main.bg).map((name) => colours[name].bg)];
							shown.slice(1).forEach((bg, i) => expect(bg, `${template.name} ${family} ${role} ${style} ${from} ${i}`).not.toBe(shown[i]));
						}
					}
	});

	it('nor have the steps, the head above them and the notes below them', () => {
		const theme = templateOf('steps')?.theme;
		if (!theme) throw new Error('no template steps');
		for (const family of FAMILY_NAMES)
			for (const role of FAMILY_ROLES) {
				const colours = coloursFor(theme, 'colourful', undefined, { family, ground: role });
				for (let count = 2; count <= 8; count++) {
					const steps = Array.from({ length: count }, (_, i) => ground(groundOf(colours, i)));
					const notes = bandRoles(colours, 3, 0, steps[count - 1]).map((name) => colours[name].bg);
					const shown = [colours.main.second, ...steps, ...notes];
					shown.slice(1).forEach((bg, i) => expect(bg, `${family} ${role} ${count} ${i}`).not.toBe(shown[i]));
				}
			}
	});

	it('keep the order of the drawings where there is no project', () => {
		const theme = templateOf('fact')?.theme;
		if (!theme) throw new Error('no template fact');
		expect(bandRoles(coloursFor(theme), 5, 0)).toEqual(['c', 'd', 'a', 'b', 'c']);
		expect(bandRoles(coloursFor(theme), 2, 2)).toEqual(['a', 'b']);
	});
});
