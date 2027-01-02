// contract-test-file: tooling
/** The words of a result for the clipboard and for a download. */
import { describe, expect, it } from 'vitest';
import { resultText, tableText, transcriptText } from './resultText';

describe('the words of a result', () => {
	it('copies code as it is', () => {
		expect(resultText('code', '', { code: 'a\n\tb', language: 'ts' })).toBe('a\n\tb');
	});
	it('keeps every cell of a table in its column, also an empty one', () => {
		expect(tableText({ code: '| Day | Hours | Note |\n|---|---|---|\n| Mon |  | off |\n' })).toBe('Day\tHours\tNote\nMon\t\toff');
	});
	it('lists the links of a search below its query', () => {
		expect(resultText('web', 'search', { query: 'dinner', provider: 'P', results: [{ url: 'https://example.org/a' }, { title: 'no link' }] })).toBe(
			'*Query:*\n"dinner"\n\n*Provider:*\nP\n\n*Results:*\n- https://example.org/a'
		);
	});
	it('joins the transcripts that have words', () => {
		expect(transcriptText({ results: [{ transcript: 'Hello', url: 'https://example.org/v', metadata: { title: 'Talk' } }, { url: 'x' }] })).toBe(
			'# Talk\n\nSource: https://example.org/v\n\nHello'
		);
	});
	it('shows the steps of a calculation once', () => {
		expect(resultText('math', 'calculate', { query: '2+2', results: [{ expression: '2+2', result: '4', steps: ['add'] }] })).toBe(
			'Expression: 2+2\n= 4\n  Step 1: add'
		);
	});
	it('never copies what opens an encrypted file', () => {
		const said = resultText('images', 'search', { title: 'Harbour', aes_key: 'k', aes_nonce: 'n', s3_key: 's', docx_s3_key: 'd', width: 3, parts: ['x'] });
		expect(said).toBe('title: Harbour\nwidth: 3');
	});
	it('says nothing when there is nothing to copy', () => {
		expect(resultText('images', 'search', { aes_key: 'k' })).toBe('');
	});
});
