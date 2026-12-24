// contract-test-file: tooling
/** The sentences of an answer's steps: plain words, real numbers, nothing invented. */
import { describe, expect, it } from 'vitest';
import { helperChatsStep, keptResults, madeSentence, remembered, stepSentence, type StepCall } from './steps';

const call = (app: string, skill: string, content: Record<string, unknown> = {}, state: StepCall['state'] = 'done'): string =>
	stepSentence({ app, skill, state, content, appName: 'Travel' });

describe('stepSentence', () => {
	it('uses the approved plain sentences instead of skill names', () => {
		expect(call('audio', 'transcribe')).toBe('Turned your recording into text');
		expect(call('audio', 'speak')).toBe('Made a spoken recording');
		expect(call('videos', 'get_transcript')).toBe('Got the text of the video');
		expect(call('reminder', 'set-reminder')).toBe('Set a reminder');
	});
	it('counts the results that were kept, not those a provider reported', () => {
		expect(call('travel', 'search_connections', { embed_ids: 'a|b|c', result_count: 40 })).toBe('Found 3 connections');
		expect(call('events', 'search', { results: [{}] })).toBe('Found 1 event');
		expect(call('jobs', 'search', { embed_ids: [] })).toBe('Found no jobs');
	});
	it('says no number when the call does not tell one', () => {
		expect(call('travel', 'search_connections', { query: 'Hamburg' })).toBe('Searched for “Hamburg”');
		expect(call('travel', 'search_connections')).toBe('Used Travel');
		expect(keptResults({})).toBeUndefined();
	});
	it('names what a web search looked for, and shortens a long one', () => {
		expect(call('web', 'search', { query: ' albert einstein born ', embed_ids: 'a' })).toBe('Searched for “albert einstein born”');
		const long = call('web', 'search', { query: 'word '.repeat(40) });
		expect(long.length).toBeLessThan(80);
		expect(long.endsWith('…”')).toBe(true);
	});
	it('names the place of a forecast only when it is known', () => {
		expect(call('weather', 'forecast', { location: 'Hamburg' })).toBe('Got the forecast for Hamburg');
		expect(call('weather', 'forecast')).toBe('Got the forecast');
	});
	it('says so when it is still working or did not work', () => {
		expect(call('web', 'search', { query: 'x' }, 'running')).toBe('Searching the web');
		expect(call('some', 'other', {}, 'running')).toBe('Using Travel');
		expect(call('travel', 'search_connections', { embed_ids: 'a' }, 'failed')).toBe('Travel did not work');
	});
	it('a skill nobody wrote a sentence for is named by its app', () => {
		expect(call('new_app', 'new_skill')).toBe('Used Travel');
	});
});

describe('other steps', () => {
	it('things the answer made', () => {
		expect(madeSentence('document', 'running')).toBe('Writing a document');
		expect(madeSentence('table', 'done')).toBe('Made a table');
		expect(madeSentence('code', 'failed')).toBe('The code did not work');
	});
	it('memories and helper chats', () => {
		expect(remembered(1)).toBe('Remembered 1 thing');
		expect(remembered(2)).toBe('Remembered 2 things');
		expect(helperChatsStep(2)).toBe('2 helper chats');
	});
});
