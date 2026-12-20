// An opened chat waits for its answers' render plans only while they are missing (TASK-3650).
import { describe, expect, it } from 'vitest';
import { answersAwaitingPlans, OPEN_PLAN_HOLD_TAIL } from '../../services/rustCore/parse/openPlanHold';

const EMPTY = { type: 'doc', content: [{ type: 'paragraph' }] };
const doc = { type: 'doc', content: [] };

describe('answersAwaitingPlans', () => {
	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('holds only for settled answers on screen that still show the empty document', () => {
		expect(answersAwaitingPlans([{ role: 'user', content: doc }, { role: 'assistant', status: 'synced', content: EMPTY }], EMPTY)).toBe(true);
		expect(answersAwaitingPlans([{ role: 'user', content: doc }, { role: 'assistant', status: 'synced', content: doc }], EMPTY)).toBe(false);
		// A streaming answer shows as it streams and never holds the chat.
		expect(answersAwaitingPlans([{ role: 'assistant', status: 'streaming', content: EMPTY }], EMPTY)).toBe(false);
		// A user message is parsed on the page and never waits.
		expect(answersAwaitingPlans([{ role: 'user', content: EMPTY }], EMPTY)).toBe(false);
		// An equal-looking but resolved document is not the placeholder.
		expect(answersAwaitingPlans([{ role: 'assistant', status: 'synced', content: { ...EMPTY } }], EMPTY)).toBe(false);
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('ignores older answers above the newest messages', () => {
		const older = { role: 'assistant', status: 'synced', content: EMPTY };
		const newest = Array.from({ length: OPEN_PLAN_HOLD_TAIL }, () => ({ role: 'assistant', status: 'synced', content: doc }));
		expect(answersAwaitingPlans([older, ...newest], EMPTY)).toBe(false);
	});
});
