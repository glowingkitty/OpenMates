// contract-test-file: tooling
import { describe, expect, it, vi } from 'vitest';
import { hasStandIn, withHiddenWords } from './cardName';

// The unit tests do not know the package's name: this is the real file, not a stand-in.
vi.mock('@openmates/ui/src/components/enter_message/services/piiDetectionService', () =>
	import('../../../../../../../../packages/ui/src/components/enter_message/services/piiDetectionService')
);

const NAME = '[PERSON_NAME_1_77ca]';
const said = [{ role: 'user' as const, pii_mappings: [{ placeholder: NAME, original: 'Mina', type: 'PERSON_NAME' }] }];

describe('the words in a title line', () => {
	it('show a hidden name as the person typed it', () => {
		expect(withHiddenWords(`A present for ${NAME}, by Friday`, said)).toBe('A present for Mina, by Friday');
	});

	it('leave out a name this device does not hold', () => {
		expect(withHiddenWords(`A present for ${NAME}, by Friday`, [{ role: 'user' }])).toBe('A present for, by Friday');
		expect(withHiddenWords('[PERSON_NAME_2] and the garden', said)).toBe('and the garden');
		expect(withHiddenWords(NAME, [])).toBe('');
	});

	it('leave every other text as it is, brackets too', () => {
		for (const text of ['Plan  B [draft]', 'What is a[0] in C ?', 'Read [1] and [NOTE]']) {
			expect(hasStandIn(text)).toBe(false);
			expect(withHiddenWords(text, said)).toBe(text);
		}
	});
});
