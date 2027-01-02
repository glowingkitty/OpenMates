// contract-test-file: tooling
/** Which screen a tapped card opens: its result, its question or its chat. */
import { describe, expect, it } from 'vitest';
import type { TimelineCard } from './types';
import { askPictures, screenOf } from './screenOf';

const card = (more: Partial<TimelineCard> = {}): TimelineCard => ({
	id: 'c-1',
	source: 'chat',
	state: 'done',
	title: 'Bridge at sunset',
	chatId: 'c-1',
	time: 1,
	...more
});
const question = { heading: 'Which day?', text: 'Both are free.', choices: [] };
const result = { kind: 'web_page', embedId: 'e-1' } as const;

describe('screenOf', () => {
	it('opens the chat when nothing else is known', () => {
		expect(screenOf(undefined)).toBe('chat');
		expect(screenOf(card())).toBe('chat');
	});
	it('opens the chat while the picture of a card is not here yet', () => {
		expect(screenOf(card({ picture: { kind: 'image', embedId: 'e-1' } }))).toBe('chat');
	});
	it('opens a result that is itself an embed', () => {
		expect(screenOf(card({ result }))).toBe('result');
	});
	it('opens the picture a card shows large, but not while the next answer is being worked on', () => {
		askPictures((shown) => shown.chatId === 'c-1');
		expect(screenOf(card())).toBe('result');
		expect(screenOf(card({ chatId: 'c-2' }))).toBe('chat');
		expect(screenOf(card({ state: 'running' }))).toBe('chat');
		askPictures(() => false);
	});
	it('opens the chat while the next answer is being worked on', () => {
		expect(screenOf(card({ result, state: 'running' }))).toBe('chat');
	});
	it('keeps the question screen, and cards without a chat', () => {
		expect(screenOf(card({ state: 'needs_you', question }))).toBe('result');
		expect(screenOf(card({ source: 'suggestion', state: 'for_you', chatId: undefined }))).toBe('result');
	});
});
