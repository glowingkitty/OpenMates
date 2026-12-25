// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { answersOfThisCall, moodOf, spokenPart, withSaid, type Said } from './transcript';

describe('the words of a call', () => {
	it('grows a turn in place and keeps the order of the turns', () => {
		let list: Said[] = [];
		list = withSaid(list, 'u1', false, 'Find me');
		list = withSaid(list, 'u1', false, 'Find me a ramen place');
		list = withSaid(list, 'a1', true, 'Sure.');
		list = withSaid(list, 'u1', false, 'Find me a ramen place, please');
		expect(list).toEqual([
			{ id: 'u1', ai: false, text: 'Find me a ramen place, please' },
			{ id: 'a1', ai: true, text: 'Sure.' }
		]);
	});

	it('changes nothing for empty or unchanged text', () => {
		const list = withSaid([], 'u1', false, 'Hello');
		expect(withSaid(list, 'u1', false, ' Hello ')).toBe(list);
		expect(withSaid(list, 'a1', true, '  ')).toBe(list);
	});

	it('keeps the newest turns', () => {
		let list: Said[] = [];
		for (let i = 0; i < 9; i++) list = withSaid(list, `t${i}`, false, `turn ${i}`);
		expect(list.map((s) => s.id)).toEqual(['t3', 't4', 't5', 't6', 't7', 't8']);
	});

	it('keeps the glow of the user while their words are heard, and gives it to the answer', () => {
		const quiet = { userSpeaking: false, assistantSpeaking: false, liveTranscript: null };
		const heard = { messageId: 'u1', text: 'Find me' };
		expect(moodOf(quiet)).toBe('calm');
		expect(moodOf({ ...quiet, userSpeaking: true })).toBe('mine');
		expect(moodOf({ ...quiet, liveTranscript: heard })).toBe('mine');
		expect(moodOf({ ...quiet, assistantSpeaking: true, liveTranscript: heard })).toBe('its');
		expect(moodOf({ ...quiet, assistantSpeaking: true, userSpeaking: true })).toBe('mine');
	});

	it('shows an answer as far as it was spoken', () => {
		expect(spokenPart('Berlin is the\ncapital.', 3)).toBe('Berlin is the');
		expect(spokenPart('Berlin is the capital.', 0)).toBe('');
		expect(spokenPart('Berlin is the capital.', null)).toBe('Berlin is the capital.');
	});

	it('shows nothing of an earlier call: an answer counts once it is written or spoken in this one', () => {
		const quiet = { assistantSpeaking: false, assistantGenerating: false };
		const answers = answersOfThisCall();
		expect(answers.has({ ...quiet, assistantMessageId: 'old' })).toBe(false);
		expect(answers.has({ ...quiet, assistantGenerating: true, assistantMessageId: null })).toBe(false);
		expect(answers.has({ ...quiet, assistantGenerating: true, assistantMessageId: 'a1' })).toBe(true);
		expect(answers.has({ ...quiet, assistantMessageId: 'a1' }), 'spoken to the end').toBe(true);
		expect(answers.has({ ...quiet, assistantSpeaking: true, assistantMessageId: 'a2' })).toBe(true);
		expect(answers.has({ ...quiet, assistantMessageId: 'old' })).toBe(false);
		answers.clear();
		expect(answers.has({ ...quiet, assistantMessageId: 'a2' }), 'the next call').toBe(false);
	});
});
