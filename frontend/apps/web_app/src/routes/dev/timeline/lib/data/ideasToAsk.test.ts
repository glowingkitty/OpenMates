// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { DEFAULT_NEW_CHAT_SUGGESTION_KEYS } from '../../../../../../../../packages/ui/src/demo_chats/defaultNewChatSuggestions';
import type { TimelineCard } from '../core/types';
import { ROOM, askable, cellWidth, fitsTwoLines, forYouList, ideaCard, lookOf } from './ideasToAsk';

const idea = (id: string, text = `Question ${id}?`) => ({ id, text, encrypted: '' });
const none = new Set<string>();
const all = (): boolean => true;
/** Every character is 10 wide, so a card of 100 holds ten in a line. */
const widths = { question: (w: string) => w.length * 10, label: (w: string) => w.length * 10 };

describe('ideas to ask', () => {
	// contract-test: tooling
	it('takes a question only when it stands in two lines with the word before it', () => {
		const fits = (question: string): boolean => fitsTwoLines('Ask:', question, 100, widths);
		expect(['Hello you there?', 'Hello you there now?', 'Incomprehensible?'].map(fits)).toEqual([true, false, false]);
		expect(['今天世界上发生了什么事呢吗', '今天世界上发生了什么事呢吗今天世界'].map(fits)).toEqual([true, false]);
	});

	// contract-test: tooling
	it('knows the width of a card at both sizes', () => {
		expect([cellWidth(390, 'phone'), cellWidth(1280, 'laptop')]).toEqual([166, 197]);
	});

	// contract-test: tooling
	it('shows the own suggestions first and every question once', () => {
		const list = askable([idea('own', 'Same question?')], [idea('general', 'Same question?'), idea('b')], none, all);
		expect(list.map((i) => i.id)).toEqual(['own', 'b']);
	});

	// contract-test: tooling
	it('lets the next idea take the place of one that was asked', () => {
		const five = ['a', 'b', 'c', 'd', 'e'].map((id) => idea(id));
		const before = forYouList([], askable([], five, none, all).map(ideaCard), ROOM.phone).map((c) => c.sourceId);
		const after = forYouList([], askable([], five, new Set(['b']), all).map(ideaCard), ROOM.phone).map((c) => c.sourceId);
		expect([before, after]).toEqual([['a', 'b', 'c', 'd'], ['a', 'c', 'd', 'e']]);
	});

	// contract-test: tooling
	it('puts prepared things first, inside the same room', () => {
		const prepared: TimelineCard = { id: 'p', source: 'chat', state: 'for_you', forYouKind: 'prepared', title: 'Ready', time: 1 };
		const ids = forYouList([prepared], ['a', 'b', 'c', 'd'].map((id) => ideaCard(idea(id))), ROOM.phone).map((c) => c.id);
		expect(ids).toEqual(['p', 'idea-a', 'idea-b', 'idea-c']);
	});

	// contract-test: tooling
	it('has a picture for every general suggestion and none for an own one', () => {
		expect(DEFAULT_NEW_CHAT_SUGGESTION_KEYS.filter((key) => !lookOf(key))).toEqual([]);
		expect(lookOf('0b8e4c1e-5d0a-4a55-9f3d-2f6a7c1d9e10')).toBeUndefined();
	});
});
