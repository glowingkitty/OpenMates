// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { leftBehind, type Begun } from './leftBehind';

const begun: Begun = { id: 'begun', role: 'assistant', answerTo: 'question', streaming: true };

describe('an answer that stopped for a permission', () => {
	it('makes way for the whole answer to the same question', () => {
		expect(leftBehind([{ id: 'question', role: 'user', streaming: false }, begun], 'whole', 'question')).toEqual(['begun']);
	});

	it('stays while it is itself being written', () => {
		expect(leftBehind([begun], 'begun', 'question')).toEqual([]);
	});

	it('leaves finished answers and answers to other questions alone', () => {
		const messages = [{ ...begun, streaming: false }, { ...begun, id: 'other', answerTo: 'another question' }, { ...begun, id: 'unknown', answerTo: undefined }];
		expect(leftBehind(messages, 'whole', 'question')).toEqual([]);
		expect(leftBehind([begun], 'whole', undefined)).toEqual([]);
	});
});
