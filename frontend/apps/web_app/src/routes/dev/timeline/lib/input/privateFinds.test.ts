// contract-test-file: tooling
import { expect, test, vi } from 'vitest';
import type { PIIMatch, PIIType } from '@openmates/ui/src/components/enter_message/services/piiDetectionService';
import { arePiecesOf, countOf, detailsOf, idsBefore, movedFinds, neverHideWords, withoutShared } from './privateFinds';

// The app's real functions: the unit tests do not know the package's own name.
vi.mock('@openmates/ui/src/components/enter_message/services/piiDetectionService', () =>
	import('../../../../../../../../packages/ui/src/components/enter_message/services/piiDetectionService')
);
vi.mock('@openmates/ui/src/components/enter_message/services/webPIIMatches', () =>
	import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIMatches')
);

/** What the check would give for these words in the text, in their order. */
function finds(text: string, ...words: [PIIType, string, string?][]): PIIMatch[] {
	let from = 0;
	return words.map(([type, match, id]) => {
		const startIndex = text.indexOf(match, from);
		from = startIndex + match.length;
		return { id: id ?? `pii-${type}-${startIndex}`, type, match, startIndex, endIndex: from, placeholder: `[${type}]` };
	});
}

test('first and last name are one detail, two names are two', () => {
	const text = 'Jana Wolff and Tom';
	const details = detailsOf(text, finds(text, ['PERSON_NAME', 'Jana'], ['PERSON_NAME', 'Wolff'], ['PERSON_NAME', 'Tom']));
	expect(details.map((d) => [d.text, d.kind, d.parts.length])).toEqual([['Jana Wolff', 'name', 2], ['Tom', 'name', 1]]);
	expect(neverHideWords(details[0])).toEqual(['Jana Wolff']);
});

test('the parts of an address are one detail and are remembered one by one', () => {
	const text = 'Hauptstr. 5, 10115 is where I live';
	const [address, ...more] = detailsOf(text, finds(text, ['ADDRESS', 'Hauptstr.'], ['ADDRESS', '5'], ['ADDRESS', '10115']));
	expect(more).toEqual([]);
	expect([address.text, address.kind]).toEqual(['Hauptstr. 5, 10115', 'address']);
	expect(neverHideWords(address)).toEqual(['Hauptstr.', '5', '10115']);
});

test('a key and a personal entry can only be shared this time', () => {
	const text = 'sk-abc my dog Rex';
	const details = detailsOf(text, finds(text, ['OPENAI_KEY', 'sk-abc'], ['GENERIC_SECRET', 'Rex', 'pii-PERSONAL_DATA-1-14']));
	expect(details.map((d) => d.canNeverHide)).toEqual([false, false]);
});

test('the same detail written twice counts once', () => {
	const text = 'Tom, tom and Ann';
	expect(countOf(detailsOf(text, finds(text, ['PERSON_NAME', 'Tom'], ['PERSON_NAME', 'tom'], ['PERSON_NAME', 'Ann'])))).toBe(2);
});

test('while the person writes, untouched marks move along and changed ones go', () => {
	const before = 'Ask Ann now';
	const found = finds(before, ['PERSON_NAME', 'Ann']);
	const after = (text: string): (string | undefined)[] => movedFinds(found, before, text).map((f) => text.slice(f.startIndex, f.endIndex));
	expect(after('Please ask Ann now')).toEqual(['Ann']);
	expect(after('Ask Ann now or later')).toEqual(['Ann']);
	expect(after('Ask Anna now'), 'another word').toEqual([]);
	expect(after('Ask An now')).toEqual([]);
	expect(after('')).toEqual([]);
});

test('a shared word stays shared although its id depends on its place', async () => {
	const text = 'Write to jana@example.org or jana@example.org';
	const shared = [{ type: 'EMAIL' as const, text: 'jana@example.org' }];
	const known = idsBefore(text, {}, shared);
	const all = finds(text, ['EMAIL', 'jana@example.org'], ['EMAIL', 'jana@example.org']);
	expect(all.every((f) => known.has(f.id)), 'both places are known before').toBe(true);

	let runs = 0;
	const check = async (ids: ReadonlySet<string>): Promise<PIIMatch[]> => (runs++, all.filter((f) => !ids.has(f.id)));
	const { ids, found } = await withoutShared(check, (f) => f.match, shared, new Set());
	expect([found.length, ids.size, runs]).toEqual([0, 2, 2]);
});

test('what is not shared is never let through', async () => {
	const text = 'Jana and Tom';
	const all = finds(text, ['PERSON_NAME', 'Jana'], ['PERSON_NAME', 'Tom']);
	const { ids, found } = await withoutShared(async (known) => all.filter((f) => !known.has(f.id)), (f) => f.match, [{ type: 'PERSON_NAME', text: 'Jana' }], new Set());
	expect(found.map((f) => f.match)).toEqual(['Tom']);
	expect(ids.has(all[1].id)).toBe(false);
});

test('a check that names the word anew each time ends, and the word is hidden', async () => {
	let runs = 0;
	const { found } = await withoutShared(async () => [{ id: `new-${++runs}` }], () => 'Jana', [{ type: 'PERSON_NAME', text: 'Jana' }], new Set());
	expect(runs).toBe(5);
	expect(found).toHaveLength(1);
});

test('a choice counts for these words only, also with the chosen model in front', () => {
	expect(arePiecesOf('Ask Ann', ['@ai-model:some-model Ask Ann'])).toBe(true);
	expect(arePiecesOf('Ask Ann', ['Ask Tom'])).toBe(false);
	expect(arePiecesOf('Ask Ann', [])).toBe(false);
});
