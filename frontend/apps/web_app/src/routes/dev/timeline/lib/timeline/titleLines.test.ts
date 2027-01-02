// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import type { TimelineCard } from '../core/types';
import { longRows, titleKeeper } from './titleLines';

const card = (title: string, project = false): TimelineCard => ({
	id: title,
	source: 'chat',
	state: 'done',
	title,
	time: 1,
	project: project ? ({ id: 'p', name: 'Garden' } as TimelineCard['project']) : undefined
});
/** 10 px per letter. */
const measure = (title: string): number => title.length * 10;

describe('rows with a title of two lines', () => {
	// contract-test: tooling
	it('counts a row once, whichever card is long', () => {
		const cards = [card('Tea'), card('A long story'), card('A long tale'), card('Another long one'), card('Tea')];
		expect(longRows(cards, 128, measure)).toBe(2);
	});
	// contract-test: tooling
	it('counts the project icon beside the title', () => {
		expect(longRows([card('Ten letter')], 128, measure)).toBe(0);
		expect(longRows([card('Ten letter', true)], 128, measure)).toBe(1);
	});
});

describe('titles while someone reads further up', () => {
	const story = { ...card('A long story'), id: 'one' };
	const tea = { ...card('Tea'), id: 'one' };
	// contract-test: tooling
	it('keep their lines when the name gets shorter or longer', () => {
		const shrinks = titleKeeper();
		expect(shrinks([story], true, 128, measure).size).toBe(0);
		const held = shrinks([tea], true, 128, measure);
		expect(held.get('one')).toBe(2);
		expect(longRows([tea], 128, measure, held)).toBe(1);

		const grows = titleKeeper();
		grows([tea], true, 128, measure);
		expect(grows([story], true, 128, measure).get('one')).toBe(1);
	});
	// contract-test: tooling
	it('take the lines they need once the list is back at Now', () => {
		const keep = titleKeeper();
		keep([story], true, 128, measure);
		expect(keep([tea], false, 128, measure).size).toBe(0);
		expect(keep([tea], true, 128, measure).size).toBe(0);
	});
});
