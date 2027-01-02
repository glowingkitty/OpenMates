// contract-test-file: tooling
import { describe, expect, it, vi } from 'vitest';
import { namesFrom, namesInArticles, withNames } from './hiddenNames';

// The unit tests do not know the package's name: this is the real file, not a stand-in.
vi.mock('@openmates/ui/src/components/enter_message/services/piiDetectionService', () =>
	import('../../../../../../../../packages/ui/src/components/enter_message/services/piiDetectionService')
);

const FIRST = '[PERSON_NAME_1_77ca]';
const LAST = '[PERSON_NAME_2_91bd]';
const question = {
	role: 'user' as const,
	content: `When was ${FIRST} ${LAST} born?`,
	pii_mappings: [
		{ placeholder: FIRST, original: 'Albert', type: 'PERSON_NAME' },
		{ placeholder: LAST, original: 'Einstein', type: 'PERSON_NAME' }
	]
};

describe('names hidden from the AI', () => {
	it('stand on the card as the person typed them', () => {
		expect(namesFrom([question])(question.content)).toBe('When was Albert Einstein born?');
	});

	it('are put back in an answer that repeats them, whichever message hid them', () => {
		const restore = namesFrom([question, { role: 'assistant' }, { role: 'user' }]);
		expect(restore(`1. ${LAST} was born in Ulm\n2. ${LAST} moved to Munich`)).toBe('1. Einstein was born in Ulm\n2. Einstein moved to Munich');
	});

	it('are put back everywhere in a result, and the result itself keeps the stand-ins', () => {
		const stored = { receiver: LAST, count: 2, lines: [{ text: `Hi ${FIRST}` }, null] };
		expect(withNames(stored, namesFrom([question]))).toEqual({ receiver: 'Einstein', count: 2, lines: [{ text: 'Hi Albert' }, null] });
		expect(stored.receiver).toBe(LAST);
	});

	it('are put back in the article a question names, and only there', () => {
		const restore = namesFrom([question]);
		expect(namesInArticles(`@wikipedia:en:${FIRST}_${LAST} Who was ${LAST}?`, restore)).toBe(`@wikipedia:en:Albert_Einstein Who was ${LAST}?`);
		const whole = namesFrom([{ role: 'user', pii_mappings: [{ placeholder: FIRST, original: 'Albert Einstein', type: 'PERSON_NAME' }] }]);
		expect(namesInArticles(`@wikipedia:de:${FIRST} Wer war das?`, whole)).toBe('@wikipedia:de:Albert_Einstein Wer war das?');
	});

	it('leave a message without hidden details as it is', () => {
		expect(namesFrom([{ role: 'user' }])('What is the capital of Germany?')).toBe('What is the capital of Germany?');
	});
});
