// contract-test-file: tooling
/** The page of one code file, and which files keep today's view. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./CodeText.svelte', () => ({ default: {} }));

const { codePage, writtenBy } = await import('./codeFile');
const file = { code: 'a = 1\nprint(a)\n', language: 'python', filename: 'work/tip.py' };

describe('the page of a code file', () => {
	it('names the file, its language and its length, and shows the code', () => {
		expect(codePage(file)).toMatchObject({
			app: 'code', title: 'tip.py', source: 'Python, 2 lines', plain: true, goInView: 'embed-run-button', goShowsView: true,
			content: { file: { code: 'a = 1\nprint(a)', language: 'python' } }
		});
	});
	it('reads language and name from the first line of older files', () => {
		expect(codePage({ code: 'python:tip.py\nprint(1)' })).toMatchObject({ title: 'tip.py', source: 'Python, 1 line' });
	});
	it('has a name also for code without one', () => {
		expect(codePage({ code: 'print(1)', language: 'python' })?.title).toBe('Code');
	});
	it.each([
		['nothing in it', { code: ' \n' }],
		['changes to a file', { code: '-a\n+b', language: 'diff' }],
		['a page with a preview', { code: '<html></html>', language: 'html', filename: 'a.html' }],
		['a text with a preview', { code: '# Title', language: 'markdown' }],
		['a file that is still being written', { ...file, status: 'processing' }],
		['a file with earlier versions', { ...file, version_number: 2 }]
	])('leaves %s to today\'s view', (_, content) => {
		expect(codePage(content)).toBeNull();
	});
});

describe('what a run wrote', () => {
	const event = (kind: 'status' | 'stdout' | 'stderr', text: string) => ({ kind, text, timestamp: 1 });
	it('leaves out the lines about the run itself', () => {
		const events = [event('status', 'Running tip.py\n'), event('stdout', '7.2\n'), event('stderr', 'careful\n'), event('status', 'Exited with code 0\n')];
		expect(writtenBy({ output: 'all of it', events })).toBe('7.2\ncareful');
	});
	it('takes the whole output when the run kept no separate lines', () => {
		expect(writtenBy({ output: '7.2\n' })).toBe('7.2');
	});
});
