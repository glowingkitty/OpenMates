// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { countOf, type StepsInfo } from './steps';

const some = (lang?: string): StepsInfo => ({ template: 'steps', lang, title: 'Tea', steps: [{ title: 'Boil' }, { title: 'Pour' }] });

describe('number of steps', () => {
	it('is said in the language of the picture, or not at all', () => {
		expect(countOf(some())).toBe('2 steps');
		expect(countOf(some('de-DE'))).toBe('2 Schritte');
		expect(countOf(some('fr'))).toBeUndefined();
	});
});
