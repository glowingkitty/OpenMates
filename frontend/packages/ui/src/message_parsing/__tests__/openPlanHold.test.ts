// An opened chat waits for its answers' render plans only while they are missing (TASK-3650).
import { describe, expect, it } from 'vitest';
import { answersAwaitingPlans, isPlaceholderDocument, OPEN_PLAN_HOLD_TAIL } from '../../services/rustCore/parse/openPlanHold';

const placeholder = () => ({ type: 'doc', content: [{ type: 'paragraph' }] });
const answerDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Answer' }] }] };
const pending = () => true;

describe('answersAwaitingPlans', () => {
	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('holds only for settled answers that still show the placeholder while their plan is pending', () => {
		expect(answersAwaitingPlans([{ role: 'user', content: answerDoc }, { role: 'assistant', status: 'synced', content: placeholder() }], pending)).toBe(true);
		expect(answersAwaitingPlans([{ role: 'user', content: answerDoc }, { role: 'assistant', status: 'synced', content: answerDoc }], pending)).toBe(false);
		// The page keeps messages in Svelte state: a proxied copy of the placeholder still counts.
		const proxied = new Proxy(placeholder(), {});
		expect(answersAwaitingPlans([{ role: 'assistant', status: 'synced', content: proxied }], pending)).toBe(true);
		// A plan that is no longer pending (resolved to an empty answer, or failed) never holds.
		expect(answersAwaitingPlans([{ role: 'assistant', status: 'synced', content: placeholder() }], () => false)).toBe(false);
		// A streaming answer shows as it streams and never holds the chat.
		expect(answersAwaitingPlans([{ role: 'assistant', status: 'streaming', content: placeholder() }], pending)).toBe(false);
		// A user message is parsed on the page and never waits.
		expect(answersAwaitingPlans([{ role: 'user', content: placeholder() }], pending)).toBe(false);
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('ignores older answers above the newest messages', () => {
		const older = { role: 'assistant', status: 'synced', content: placeholder() };
		const newest = Array.from({ length: OPEN_PLAN_HOLD_TAIL }, () => ({ role: 'assistant', status: 'synced', content: answerDoc }));
		expect(answersAwaitingPlans([older, ...newest], pending)).toBe(false);
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('recognises the placeholder document by shape only', () => {
		expect(isPlaceholderDocument(placeholder())).toBe(true);
		expect(isPlaceholderDocument({ type: 'doc', content: [{ type: 'paragraph', content: [] }] })).toBe(true);
		expect(isPlaceholderDocument(answerDoc)).toBe(false);
		expect(isPlaceholderDocument({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph' }] })).toBe(false);
		expect(isPlaceholderDocument(null)).toBe(false);
	});
});
