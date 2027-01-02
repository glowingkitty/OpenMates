// contract-test-file: tooling
import { describe, expect, it, vi } from 'vitest';
import { namesFrom } from '../data/hiddenNames';
import { hiddenIn } from './hiddenMarks';
import { askedWords } from './words';

// The app's real function: the unit tests do not know the package's own name.
vi.mock('@openmates/ui/src/components/enter_message/services/piiDetectionService', () =>
	import('../../../../../../../../packages/ui/src/components/enter_message/services/piiDetectionService')
);
vi.mock('@openmates/ui/src/components/enter_message/services/webPIIMatches', () =>
	import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIMatches')
);

const NAME = { placeholder: '[PERSON_NAME_1_ab]', original: 'Jana Wolff', type: 'PERSON_NAME' };
const MAIL = { placeholder: '[EMAIL_1_cd]', original: 'jana@example.org', type: 'EMAIL' };
const hid = { role: 'user' as const, pii_mappings: [NAME, MAIL] };

describe('private details in a sent question', () => {
	it('are the ones hidden in this question', () => {
		const words = namesFrom([hid])(`Write to ${NAME.placeholder}, ${MAIL.placeholder}.`);
		expect(words).toBe('Write to Jana Wolff, jana@example.org.');
		expect(hiddenIn(hid, words)).toEqual([MAIL, NAME]);
	});

	it('leaves a word unmarked that was shared in this question and hidden only in an earlier one', () => {
		const shared = { role: 'user' as const, pii_mappings: [MAIL] };
		expect(hiddenIn(shared, 'Write to Jana Wolff, jana@example.org.')).toEqual([MAIL]);
	});

	it('are marked beside a result the question is about', () => {
		const about = '```json\n' + JSON.stringify({ type: 'website', embed_id: 'w', reference_only: true }) + '\n```';
		const words = askedWords(namesFrom([hid])(`Would ${NAME.placeholder} like it?\n\n${about}`));
		expect(words).toBe('Would Jana Wolff like it?');
		expect(hiddenIn(hid, words)).toEqual([NAME]);
	});

	it('marks nothing when nothing was hidden', () => {
		expect(hiddenIn({ pii_mappings: undefined }, 'Write to the garden team.')).toEqual([]);
		expect(hiddenIn({ pii_mappings: [{ ...NAME, original: '' }] }, 'Write to the garden team.')).toEqual([]);
	});

	it('marks a name whose parts were hidden one by one as one, and a part that stands alone too', () => {
		const first = { placeholder: '[PERSON_NAME_1_a]', original: 'Jana', type: 'PERSON_NAME' };
		const last = { placeholder: '[PERSON_NAME_2_b]', original: 'Wolff', type: 'PERSON_NAME' };
		const words = 'Write to Jana Wolff, Jana knows the garden.';
		expect(hiddenIn({ pii_mappings: [first, last] }, words)).toEqual([
			{ original: 'Jana Wolff', placeholder: '[PERSON_NAME_1_a] [PERSON_NAME_2_b]', type: 'PERSON_NAME' },
			last,
			first
		]);
		expect(hiddenIn({ pii_mappings: [first, last] }, 'Jana, then Wolff').map((m) => m.original)).toEqual(['Wolff', 'Jana']);
	});
});
