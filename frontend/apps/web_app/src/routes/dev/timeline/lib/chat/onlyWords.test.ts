// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { onlyWords, wordsShow } from './onlyWords';

describe('which answers have a picture of their own', () => {
	it('not one of plain sentences', () => {
		expect(wordsShow('Many people did, and each of them built on others. Nobody was alone with it.')).toBe(false);
		expect(wordsShow('')).toBe(false);
	});
	it('one with a table, steps or code', () => {
		expect(wordsShow('Compared:\n\n| | Oak | Stone |\n|---|---|---|\n| Price | low | high |\n| Care | oil | none |')).toBe(true);
		expect(wordsShow('Do this:\n\n1. Soak the beans.\n2. Boil them.\n3. Let them rest.')).toBe(true);
		expect(wordsShow('Run it:\n\n```sh\nls -la\n```')).toBe(true);
	});
	it('a real picture always counts, a missing one never', () => {
		expect(onlyWords({ kind: 'image', url: 'blob:a' })).toBe(false);
		expect(onlyWords(undefined)).toBe(true);
	});
});
