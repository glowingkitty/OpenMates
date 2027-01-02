// contract-test-file: tooling
import { expect, it } from 'vitest';
import { inOrder } from './order';

const user = (id: string, createdAt: number) => ({ id, role: 'user', createdAt });
const answer = (id: string, createdAt: number, answerTo?: string) => ({ id, role: 'assistant', createdAt, answerTo });
const ids = (list: { id: string }[]): string => list.map((m) => m.id).join(' ');

it('messages stand in the order of their times', () => {
	expect(ids(inOrder([answer('a1', 2, 'q1'), user('q2', 3), user('q1', 1)]))).toBe('q1 a1 q2');
});

it('a question that was sent again and got a new time still stands above its answer', () => {
	expect(ids(inOrder([answer('a1', 11, 'q1'), user('q1', 40)]))).toBe('q1 a1');
	expect(ids(inOrder([user('q1', 1), answer('a1', 2, 'q1'), answer('a2', 11, 'q2'), user('q2', 40)]))).toBe('q1 a1 q2 a2');
});

it('two answers to one question both stand below it, in their own order', () => {
	expect(ids(inOrder([answer('a1', 11, 'q1'), answer('a2', 12, 'q1'), user('q1', 40)]))).toBe('q1 a1 a2');
});

it('an answer whose question is not known or not here stays where its time puts it', () => {
	expect(ids(inOrder([answer('a1', 1), user('q1', 2), answer('a2', 3, 'elsewhere')]))).toBe('a1 q1 a2');
});
