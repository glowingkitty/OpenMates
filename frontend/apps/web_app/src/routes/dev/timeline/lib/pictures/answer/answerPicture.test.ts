/** The picture of an answer holds real words of that answer, in the layout its content asks for. */
import { describe, expect, it } from 'vitest';
import { EVERYDAY_ANSWERS, EVERYDAY_QUESTIONS } from '../../../../../../../tests/timeline/helpers/everyday-answers';
import type { DrawnPicture } from '../../core/types';
import { lookOf } from '../tint';
import { answerPicture, questionPicture } from './answerPicture';
import { plain } from './blocks';

const of = (name: string): DrawnPicture => {
	const answer = EVERYDAY_ANSWERS.find((entry) => entry.name === name)!;
	return answerPicture(answer.markdown, answer.tint);
};
const cells = (picture: DrawnPicture) => (picture.rows ?? []).map((row) => row.cells);
const texts = (picture: DrawnPicture) =>
	[picture.heading, picture.figure, ...cells(picture).flat()].filter((text): text is string => Boolean(text));
const letters = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

describe('a phrase of two sentences', () => {
	// contract-test: tooling
	it('is not repeated below itself', () => {
		const only = answerPicture('"Most of the plan is done. The next phase starts now."', 'x');
		expect(only).toMatchObject({ layout: 'quote', heading: 'Most of the plan is done. The next phase starts now' });
		expect(only.rows).toBeUndefined();
		const more = answerPicture('"The plan is done. We start now."\n\nIt sounds friendly and stays short.', 'x');
		expect(cells(more)).toEqual([['It sounds friendly and stays short']]);
	});
});

describe('the answer of a call', () => {
	// contract-test: tooling
	it.each([
		['You want to know why the sky is blue. Air scatters blue light more than red light.', 'Air scatters blue light'],
		['You’d like an overview of your chats.\n\nMost of them are about travel.', 'Most of them'],
		['Du möchtest wissen, warum der Himmel blau ist. Luft streut blaues Licht stärker als rotes.', 'Luft streut']
	])('does not show the question said again: %s', (said, begins) => {
		const picture = answerPicture(said, 'x');
		expect(texts(picture)[0]).toContain(begins);
		expect(texts(picture).join(' ')).not.toMatch(/You want|You’d like|Du möchtest/);
	});
	// contract-test: tooling
	it('is the title alone while nothing else has been said', () => {
		for (const said of ['You want to know why the sky is blue.', 'Got it, you want to know why the sky is blue.', 'Du möchtest wissen, warum der Himmel blau ist.'])
			expect(answerPicture(said, 'x')).toEqual({ layout: 'text', titled: true, tint: 'x' });
	});
	// contract-test: tooling
	it('goes when it is a question that the answer then answers', () => {
		expect(texts(answerPicture('Why is the sky blue? Air scatters blue light more than red light.', 'x')).join(' ')).not.toContain('Why');
	});
	// contract-test: tooling
	it('stays when it is the question of the answer or says a number', () => {
		expect(texts(answerPicture('Which city do you mean?', 'x'))[0]).toContain('Which city');
		expect(texts(answerPicture('You want 200 g of flour.', 'x')).join(' ')).toContain('200 g');
	});
});

describe('layout follows the content', () => {
	// contract-test: tooling
	it.each([
		['Pancakes', 'list'], ['Weekend in Lisbon', 'steps'], ['Remove duplicates', 'code'],
		['Steuererklärung', 'list'], ['Train station in Spanish', 'quote'], ['Phone comparison', 'table'],
		['Capital of Australia', 'text'], ['Distance to the Moon', 'number'], ['Why cities feel hotter', 'text'],
		['Mietvertrag prüfen', 'steps'], ['Reset the router', 'steps'], ['Tip for dinner', 'number'],
		['Bakery slogan', 'quote'], ['Mail to the landlord', 'text'], ['Monthly budget', 'table'],
		['Packing for Norway', 'list'], ['Sleep better', 'list'], ['Fernweh', 'quote'],
		['Disk space command', 'code'], ['Museums tonight', 'steps'], ['Meeting notes', 'text'], ['Short yes', 'text']
	])('%s is drawn as %s', (name, layout) => {
		expect(of(name).layout).toBe(layout);
	});
});

describe('every word is a word of the answer', () => {
	// contract-test: tooling
	it.each(EVERYDAY_ANSWERS.map((answer) => [answer.name, answer] as const))('%s', (_, answer) => {
		const picture = answerPicture(answer.markdown, answer.tint);
		const source = ` ${letters(plain(answer.markdown.replace(/\n/g, ' ').replace(/[|#]/g, ' ')))} `;
		for (const text of texts(picture)) {
			// whole words in their real order: a cut never leaves half a word
			expect(source, text).toContain(` ${letters(text)} `);
			expect(text, 'no markdown is left').not.toMatch(/\*\*|\]\(|^#|embed|`/);
		}
		expect(texts(picture).length + (picture.code ? 1 : 0)).toBeGreaterThan(0);
		expect(picture.rows?.length ?? 0).toBeLessThanOrEqual(picture.layout === 'table' ? 6 : 5);
		expect(picture.tint).toBe(answer.tint);
	});
});

describe('content', () => {
	// contract-test: tooling
	it('takes the title of the answer, not the polite opening', () => {
		expect(of('Pancakes').heading).toBe('Fluffy pancakes for four');
		expect(of('Weekend in Lisbon').heading).toBe('A relaxed plan for your weekend');
		expect(of('Short yes').heading).toMatch(/^Yes, you can take both together/);
		expect(answerPicture('Certainly! Bread keeps longest in a clay pot.', 't').heading).toBe('Bread keeps longest in a clay pot');
		expect(answerPicture('Gerne! Brot hält im Tontopf am längsten.', 't').heading).toBe('Brot hält im Tontopf am längsten');
	});
	// contract-test: tooling
	it('reads tables with their column names and marks the emphasised row', () => {
		expect(cells(of('Phone comparison')).slice(0, 2)).toEqual([['', 'Aurora 12', 'Pebble 5'], ['Price', '799 €', '549 €']]);
		expect(of('Monthly budget').rows!.map((row) => Boolean(row.strong))).toEqual([false, false, false, false, false, true]);
	});
	// contract-test: tooling
	it('takes up to five rows of a table along and says how many there are', () => {
		const rows = ['Red lentils', 'Carrots', 'Onions', 'Lemons', 'Rice', 'Salt'].map((name) => `| ${name} | 4 |`);
		const table = (count: number) => answerPicture(`| What | How much |\n|---|---|\n${rows.slice(0, count).join('\n')}`, 't');
		expect([4, 5, 6].map((count) => table(count).rows?.length)).toEqual([5, 6, 6]);
		expect([4, 5, 6].map((count) => table(count).total)).toEqual([undefined, undefined, 6]);
	});
	// contract-test: tooling
	it('compares two things and leaves out no row in between, however long its cells are', () => {
		const head = '| | Oak | Laminate | Stone |\n|---|---|---|---|\n';
		const picture = answerPicture(
			`${head}| Price | about average | rather low | rather high |\n| Look | warm, a little different on every board | even, always the same pattern | cool, with grey or brown veins |\n| Maintenance | regularly oiled | nothing needed | sealed sometimes |`, 't'
		);
		expect(picture.layout).toBe('table');
		expect(cells(picture).map((row) => row[0])).toEqual(['', 'Price', 'Look', 'Maintenance']);
		expect(cells(picture).every((row) => row.length === 3)).toBe(true);
	});
	// contract-test: tooling
	it('compares all three things when they fit, with fewer rows', () => {
		const picture = answerPicture(
			'| | Oak | Laminate | Stone |\n|---|---|---|---|\n| Price | medium | low | high |\n| Hot pans | no | no | yes |\n| Scratches | can be sanded | stay | rare |\n| Care | oil twice a year | none | seal now and then |', 't'
		);
		expect(cells(picture).slice(0, 3)).toEqual([['', 'Oak', 'Laminate', 'Stone'], ['Price', 'medium', 'low', 'high'], ['Hot pans', 'no', 'no', 'yes']]);
	});
	// contract-test: tooling
	it('takes the next sentence along when the first one only answers yes, no or mostly', () => {
		const heading = (text: string) => answerPicture(text, 't').heading;
		expect(heading('Ja, meistens. Das Meer ist im Oktober oft wärmer als im Juni, und tagsüber sind es angenehme gut zwanzig Grad.')).toBe(
			'Ja, meistens. Das Meer ist im Oktober oft wärmer als im Juni'
		);
		expect(heading('**No, not really.** Bread dries out faster in the fridge.')).toBe('No, not really. Bread dries out faster in the fridge');
		expect(heading('Yes, if the bananas are almost black. They are sweet enough then.')).toBe('Yes, if the bananas are almost black');
		expect(heading('No, it is Canberra. Sydney is only larger.')).toBe('No, it is Canberra');
	});
	// contract-test: tooling
	it('keeps what is ticked and what is open', () => {
		expect(of('Packing for Norway').rows!.map((row) => row.done)).toEqual([true, true, false, false]);
	});
	// contract-test: tooling
	it('sets the result of a calculation, not its first number', () => {
		expect(of('Tip for dinner')).toMatchObject({ figure: '12.60 €', heading: '15 % of 84 €' });
	});
	// contract-test: tooling
	it('does not take a year for a figure', () => {
		expect(answerPicture('The Berlin Wall fell in **1989**.', 't').layout).not.toBe('number');
	});
	// contract-test: tooling
	it('keeps dates and abbreviations in one sentence', () => {
		expect(answerPicture('Die Frist endet am 31. Juli, z. B. für Angestellte. Danach wird es teuer.', 't').heading).toBe(
			'Die Frist endet am 31. Juli, z. B. für Angestellte'
		);
	});
	// contract-test: tooling
	it('is a picture and not a text: few words, whatever the length of the answer', () => {
		for (const answer of EVERYDAY_ANSWERS) {
			const picture = answerPicture(answer.markdown, answer.tint);
			const words = texts(picture).join(' ').split(/\s+/).length;
			expect(words, answer.name).toBeLessThanOrEqual(picture.layout === 'table' ? 36 : 32);
			for (const row of cells(picture)) expect(row.join(' ').length, answer.name).toBeLessThanOrEqual(61);
		}
	});
	// contract-test: tooling
	it('draws the names a longer answer sets in bold', () => {
		const long = `Berlin has several calm lakes. ${'The water is clean and there is shade. '.repeat(12)}Try **Schlachtensee**, **Krumme Lanke** or **Plötzensee**.`;
		expect(cells(answerPicture(long, 't'))).toEqual([['Schlachtensee'], ['Krumme Lanke'], ['Plötzensee']]);
	});
	// contract-test: tooling
	it('leaves embed references and app results out', () => {
		expect(cells(of('Museums tonight'))[0]).toEqual(['Museum of Light', 'open until 22:00']);
	});
	// contract-test: tooling
	it('starts code at the first line that does something', () => {
		expect(of('Remove duplicates').code).toMatch(/^export function unique/);
	});
	// contract-test: tooling
	it('gives an empty picture for an answer without words', () => {
		expect(answerPicture('', 't')).toEqual({ layout: 'text', tint: 't' });
		expect(answerPicture('```json\n{"type":"image","embed_id":"x"}\n```', 't')).toEqual({ layout: 'text', tint: 't' });
	});
	// contract-test: tooling
	it('stays fast on a very long answer', () => {
		const long = `${'word '.repeat(40)}. ${'*'.repeat(3000)} ${'[a '.repeat(2000)}\n`.repeat(20);
		const start = performance.now();
		answerPicture(long, 't');
		expect(performance.now() - start).toBeLessThan(1000);
	});
});

describe('points and sentences are written in full', () => {
	const list = (...items: string[]) => cells(answerPicture(items.map((item) => `- ${item}`).join('\n'), 't'));

	// contract-test: tooling
	it('ends a point where its first clause ends, without dots', () => {
		expect(list(
			'Kette reinigen und mit zähem Öl schmieren, danach alle zwei Wochen wiederholen',
			'Reifen mit etwas weniger Druck fahren, dann greifen sie besser',
			'Bremsbeläge und Licht prüfen'
		)).toEqual([['Kette reinigen und mit zähem Öl schmieren'], ['Reifen mit etwas weniger Druck fahren'], ['Bremsbeläge und Licht prüfen']]);
	});
	// contract-test: tooling
	it('never drops a condition or half of an enumeration silently', () => {
		const [safe, mix] = list(
			'You can take both tablets together, unless your doctor told you something else',
			'Whisk the flour, sugar and eggs until the batter has no lumps left in it'
		).flat();
		expect(safe).toMatch(/…$/);
		expect(mix).toMatch(/…$/);
		expect(list('If the light is red, wait for ten minutes before you plug it in', 'Then start it').flat()[0]).toMatch(/…$/);
	});
	// contract-test: tooling
	it('leaves a cut point out when enough others are whole, but never a step', () => {
		const long = 'A very long point without any clause that just keeps going on and on for ever';
		expect(list('Red apples', long, 'Green pears', 'Ripe plums').flat()).toEqual(['Red apples', 'Green pears', 'Ripe plums']);
		const steps = answerPicture(`1. Open it\n2. ${long}\n3. Close it\n4. Go home`, 't');
		expect(steps.rows![1].cells[0]).toMatch(/^A very long point/);
	});
	// contract-test: tooling
	it('keeps a table of sentences a table', () => {
		const picture = answerPicture(
			'| Day | What |\n|---|---|\n| Monday | ten new words from the kitchen |\n| Tuesday | listen to a short podcast |', 't'
		);
		expect(picture.layout).toBe('table');
		expect(cells(picture)).toEqual([['Day', 'What'], ['Monday', 'ten new words from the kitchen'], ['Tuesday', 'listen to a short podcast']]);
	});
});

describe('question without an answer', () => {
	// contract-test: tooling
	it('draws the user’s own words', () => {
		const [lease, gift] = EVERYDAY_QUESTIONS.map((question) => questionPicture(question.text, question.tint));
		expect(lease).toEqual({ layout: 'question', heading: 'Is clause 7 in my lease allowed?', tint: 'home' });
		expect(gift.heading).toMatch(/^Ich brauche eine Geschenkidee für meine Mutter/);
	});
});

describe('look', () => {
	// contract-test: tooling
	it('is the same for the same chat and differs between neighbours of one project', () => {
		const home = EVERYDAY_ANSWERS.filter((answer) => answer.tint === 'home').map((answer) => lookOf(answerPicture(answer.markdown, answer.tint)));
		expect(lookOf(of('Pancakes'))).toEqual(lookOf(of('Pancakes')));
		expect(new Set(home.map((look) => JSON.stringify(look))).size).toBe(home.length);
	});
});
