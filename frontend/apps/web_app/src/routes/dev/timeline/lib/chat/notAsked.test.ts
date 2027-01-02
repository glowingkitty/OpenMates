// contract-test-file: tooling
import { expect, it } from 'vitest';
import { notAsked } from './notAsked';

it('leaves out what the person has asked, whatever its spaces and capitals, and keeps the order of the rest', () => {
	const messages = [
		{ role: 'user', content: 'Which herbs like sun?' },
		{ role: 'assistant', content: 'Find a recipe with basil' },
		{ role: 'user', content: 'Search for  edible flowers\n' }
	];
	const suggestions = ['Search for edible Flowers', 'Find a recipe with basil', 'Explain root rot'];
	expect(notAsked(suggestions, messages)).toEqual(['Find a recipe with basil', 'Explain root rot']);
	expect(notAsked(suggestions, [])).toEqual(suggestions);
});
