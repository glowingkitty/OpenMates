// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { sourceAt, sourceOf } from './answered';

describe('source', () => {
	const pages: Record<string, string> = { cited: 'https://www.esa.int/moon', shown: 'https://example.org/page' };
	const find = (answer: string, result?: string): ReturnType<typeof sourceOf> =>
		sourceOf(answer, result, (ref) => (ref in pages ? ref : null), async (id) => pages[id]);
	it('names the site of web pages only', () => {
		expect(sourceAt('https://www.esa.int/moon')).toEqual({ url: 'https://www.esa.int/moon', name: 'esa.int' });
		expect(sourceAt('javascript:alert(1)')).toBeUndefined();
		expect(sourceAt('')).toBeUndefined();
	});
	it('takes the first page the answer points to, else the page of the result', async () => {
		expect((await find('See [this](embed:cited) and [that](https://example.org).', 'shown'))?.name).toBe('esa.int');
		expect((await find('See [that](https://example.org).'))?.name).toBe('example.org');
		expect((await find('No link.', 'shown'))?.name).toBe('example.org');
	});
	it('shows none when the answer has none', async () => {
		expect(await find('The [bridge](wiki:Bridge) is red.', 'picture')).toBeUndefined();
	});
});
