import { describe, expect, it } from 'vitest';
import type { CardState, TimelineCard } from '../core/types';
import { freshAfter, movedOn } from './fresh';

const card = (id: string, state: CardState, time = 1): TimelineCard => ({ id, source: 'chat', state, title: id, time });
const ran = (...ids: string[]) => new Set(ids);

describe('the fresh answer under Now', () => {
	// contract-test: tooling
	it('is the chat that finished on this visit, never one that was done before', () => {
		expect(freshAfter(null, ran('bread'), [card('bread', 'done'), card('train', 'done', 9)], 'bread')).toBe('bread');
		expect(freshAfter(null, ran(), [card('train', 'done', 9)], undefined)).toBeNull();
	});
	// contract-test: tooling
	it('stays while other cards change, and goes with its chat', () => {
		expect(freshAfter('bread', ran(), [card('bread', 'done'), card('train', 'done', 9)], 'bread')).toBe('bread');
		expect(freshAfter('bread', ran(), [card('train', 'done', 9)], 'bread')).toBeNull();
	});
	// contract-test: tooling
	it('leaves when something new is asked, also in the same chat', () => {
		expect(freshAfter('bread', ran(), [card('bread', 'done'), card('gift', 'running')], 'bread')).toBeNull();
		expect(freshAfter('bread', ran(), [card('bread', 'running')], 'bread')).toBeNull();
	});
	// contract-test: tooling
	it('does not take the place of a chat that still runs, unless it stood there', () => {
		const cards = [card('bread', 'done'), card('gift', 'running')];
		expect(freshAfter(null, ran('bread', 'gift'), cards, 'gift')).toBeNull();
		expect(freshAfter(null, ran('bread', 'gift'), cards, 'bread')).toBe('bread');
	});
	// contract-test: tooling
	it('is left by opening something else, not by opening it', () => {
		expect(movedOn('bread', null, 'timeline')).toBe(false);
		expect(movedOn('bread', { kind: 'card', id: 'bread', mode: 'chat' }, 'timeline')).toBe(false);
		expect(movedOn('bread', { kind: 'card', id: 'train', mode: 'result' }, 'timeline')).toBe(true);
		expect(movedOn('bread', { kind: 'summary', which: 'morning', mode: 'result' }, 'timeline')).toBe(true);
		expect(movedOn('bread', null, 'settings')).toBe(true);
	});
});
