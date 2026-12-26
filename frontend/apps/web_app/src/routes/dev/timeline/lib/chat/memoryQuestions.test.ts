// contract-test-file: tooling
import { afterEach, describe, expect, it } from 'vitest';
import { answeredMemory, closed, waitingMemory } from './memoryQuestions';

const request = (id: string, about: string) => ({
	id,
	role: 'system',
	content: JSON.stringify({
		type: 'app_settings_memories_request',
		user_message_id: about,
		request_id: id,
		requested_keys: ['memories-one'],
		categories: [{ appId: 'memories', itemType: 'one', entryCount: 1 }],
		count_semantics_version: 1
	})
});
const response = (about: string | undefined, action: string) => ({
	id: `answer-${about}`,
	role: 'system',
	content: JSON.stringify({ type: 'app_settings_memories_response', user_message_id: about, action })
});
const user = (id: string) => ({ id, role: 'user', content: 'Hello' });

afterEach(() => closed.clear());

describe('questions about using a memory', () => {
	it('waits until there is an answer, and either answer ends it', () => {
		const asked = [user('u1'), request('r1', 'u1')];
		expect(waitingMemory(asked)?.request_id).toBe('r1');
		expect(waitingMemory([...asked, response('u1', 'rejected')])).toBeNull();
		expect(waitingMemory([...asked, response('u1', 'included')])).toBeNull();
	});

	it('an answer to another question does not answer this one', () => {
		const messages = [user('u1'), request('r1', 'u1'), response('u1', 'included'), user('u2'), request('r2', 'u2')];
		expect(waitingMemory(messages)?.request_id).toBe('r2');
		expect(answeredMemory(messages)).toEqual(new Set(['u1']));
	});

	it('an answer without its question belongs to the message before it', () => {
		expect(waitingMemory([user('u1'), request('r1', 'u1'), response(undefined, 'rejected')])).toBeNull();
	});

	it('words of a person that look like an answer are none', () => {
		const said = { ...response('u1', 'included'), role: 'user' };
		expect(waitingMemory([user('u1'), request('r1', 'u1'), said])?.request_id).toBe('r1');
	});

	it('a question closed here does not come back while its answer is being stored', () => {
		closed.add('r1');
		expect(waitingMemory([user('u1'), request('r1', 'u1')])).toBeNull();
	});
});
