// contract-test-file: tooling
import { expect, test } from 'vitest';
import { typedSince } from './typedSince';

test('nothing was typed since: nothing is left', () => {
	expect(typedSince('Hello there', 'Hello there')).toBe('');
	expect(typedSince('Hello there&nbsp;', 'Hello there ')).toBe('');
	expect(typedSince('Hello<br>', 'Hello')).toBe('');
	expect(typedSince('Hello', '')).toBe('');
});

test('words after the sent ones stay', () => {
	expect(typedSince('First question?', 'First question? And another')).toBe('And another');
	expect(typedSince('First&nbsp;', 'First, second')).toBe(', second'.trim());
	expect(typedSince('First.<br>', 'First. Second<br>')).toBe('Second');
});

test('a new line after the sent words stays without its empty line', () => {
	expect(typedSince('First.', 'First.<div>Second</div>')).toBe('<div>Second');
	expect(typedSince('First.<div>More.</div>', 'First.<div>More. Second</div>')).toBe('Second');
	expect(typedSince('First.', 'First.<div><br></div><div>Second</div>')).toBe('<div>Second');
});

test('a sent file goes with its words', () => {
	expect(typedSince('<img data-att="a"> Look', '<img data-att="a"> Look. Then this')).toBe('. Then this');
});

test('a drawing that was still flying into the field when it was sent goes with its words', () => {
	const drawing = (style: string): string => `<img src="blob:1" class="att drawn" data-att="a"${style}> Brighter`;
	expect(typedSince(drawing(' style="opacity: 0;"'), drawing(' style=""'))).toBe('');
	expect(typedSince(drawing(''), drawing(' style="opacity: 0;"'))).toBe('');
	expect(typedSince(drawing(' style="opacity: 0;"'), `${drawing(' style=""')}. And here`)).toBe('. And here');
});

test('changed or replaced words are never dropped', () => {
	expect(typedSince('Hello wor', 'Hello world')).toBe('Hello world');
	expect(typedSince('Hello there', 'Hi there')).toBe('Hi there');
	expect(typedSince('Hello there', 'Something else')).toBe('Something else');
});
