// contract-test-file: tooling
/** An empty wallet is told to the person; the app's other notes in a chat are not shown. */
import { expect, it, vi } from 'vitest';

vi.mock('@repo/ui', () => ({ chatDB: {} }));
import { isRefusal, refusalOf } from './refusal';

const NO_CREDITS = "You don't have enough credits to complete this request. Please buy more credits or activate auto top-up with a valid payment method.";
const question = { role: 'user', content: 'What is the capital of Germany?', created_at: 1 };
const refusal = { role: 'system', content: NO_CREDITS, created_at: 2 };

it.each([
	NO_CREDITS,
	"You don't have enough credits to run this request. Please add credits and try again.",
	'This team does not have enough credits to use OpenMates.',
	'Your credit balance could not be verified. Please try again later.',
	'Team credits could not be verified. Please try again later.'
])('knows the sentence of the server: %s', (content) => {
	expect(isRefusal({ role: 'system', content })).toBe(true);
});

it.each([
	['a note of a call', 'system', '{"type":"voice_call","action":"started"}'],
	['a note that quotes the words', 'system', '{"type":"note","title":"You do not have enough credits"}'],
	['another note', 'system', 'Call ended'],
	['an answer about credits', 'assistant', NO_CREDITS],
	['a question about credits', 'user', "Why do I read that I don't have enough credits?"]
])('leaves %s alone', (_, role, content) => {
	expect(isRefusal({ role, content })).toBe(false);
});

it('gives the card the first sentence, until something newer was said', () => {
	expect(refusalOf([question, refusal])).toBe("You don't have enough credits to complete this request.");
	expect(refusalOf([{ ...question, created_at: 2 }, refusal])).toBeDefined();
	expect(refusalOf([question, refusal, { ...question, created_at: 3 }])).toBeUndefined();
	expect(refusalOf([question])).toBeUndefined();
});
