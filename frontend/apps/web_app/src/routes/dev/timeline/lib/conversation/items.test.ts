// contract-test-file: tooling
/** The conversation's items: call lines, files, answers without words, cards and project changes. */
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@openmates/ui/src/types/chat';
import { buildItems } from './items';

// The unit setup does not resolve the package by name: these are its real parsers, by path.
vi.mock('@openmates/ui/src/services/voiceCallLifecycleEvent', () =>
	import('../../../../../../../../packages/ui/src/services/voiceCallLifecycleEvent')
);
vi.mock('@openmates/ui/src/message_parsing/voiceDeliveryCues', () =>
	import('../../../../../../../../packages/ui/src/message_parsing/voiceDeliveryCues')
);

const T0 = 1_798_000_000;

function callEvent(callId: string, action: 'started' | 'ended', at: number, seconds = 0): Message {
	return {
		message_id: `${callId}-${action}`,
		chat_id: 'chat-1',
		role: 'system',
		created_at: at,
		status: 'synced',
		content: JSON.stringify({
			schema_version: 1,
			type: 'voice_call',
			action,
			call_id: callId,
			created_at: at,
			active_elapsed_seconds: seconds
		})
	} as Message;
}

async function lines(messages: Message[], callRunning: boolean): Promise<string[]> {
	const items = await buildItems(messages, async () => null, new Map(), new Set(), callRunning);
	return items.flatMap((item) => (item.kind === 'divider' ? [item.text] : []));
}

describe('call lines in the conversation', () => {
	it('names the length of a call that ended', async () => {
		const messages = [callEvent('call-0001', 'started', T0), callEvent('call-0001', 'ended', T0 + 130, 121)];
		expect(await lines(messages, false)).toEqual([expect.stringMatching(/^Call at .+, 2 minutes$/)]);
	});

	it('never calls a past call running when its end was not saved', async () => {
		const [line] = await lines([callEvent('call-0001', 'started', T0)], false);
		expect(line).toMatch(/^Call at /);
		expect(line).not.toMatch(/minute|now/);
	});

	it('shows only the last call as running', async () => {
		const messages = [callEvent('call-0001', 'started', T0), callEvent('call-0002', 'started', T0 + 600)];
		const [first, second] = await lines(messages, true);
		expect(first).toMatch(/^Call at /);
		expect(second).toBe('Call, now');
	});
});

describe('messages of the conversation', () => {
	const EMBED = '```json\n{"type": "image", "embed_id": "picture-1"}\n```';
	const said = (id: string, role: Message['role'], content: string, at: number): Message =>
		({ message_id: id, chat_id: 'chat-1', role, content, created_at: at, status: 'synced' }) as Message;
	const build = (messages: Message[], generating: string[] = []) =>
		buildItems(messages, async () => null, new Map(), new Set(generating));

	it('keeps a picture that was sent without words', async () => {
		const items = await build([said('u1', 'user', EMBED, T0)]);
		expect(items.at(-1)).toMatchObject({ kind: 'user', text: '', withFiles: true, markdown: EMBED });
	});

	it('keeps an answer that is only a question to answer, once it is complete', async () => {
		const question = [said('a1', 'assistant', '```interactive_question\n{}\n```', T0)];
		expect(await build(question)).toMatchObject([{ kind: 'answer', rich: true }]);
		expect(await build(question, ['a1'])).toEqual([]);
	});

	it('shows at most three cards of an answer, and the change of project', async () => {
		const cards = ['c1', 'c2', 'c3', 'c4'].map((chat_id) => ({ chat_id, relation: 'changed' }));
		const items = await build([
			said('u1', 'user', 'How is the kitchen going?', T0),
			said('a1', 'assistant', 'It moved on.', T0 + 1),
			said('s1', 'system', JSON.stringify({ type: 'orchestrator_answer_cards', message_id: 'a1', cards }), T0 + 2),
			said('s2', 'system', JSON.stringify({ type: 'orchestrator_project_switch', project_id: 'p1' }), T0 + 3)
		]);
		const answer = items.find((item) => item.kind === 'answer');
		expect(answer?.kind === 'answer' && answer.cards.map((c) => c.chatId)).toEqual(['c1', 'c2', 'c3']);
		expect(items.at(-1)).toMatchObject({ kind: 'switch', projectId: 'p1' });
	});
});
