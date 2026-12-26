// contract-test-file: tooling
/**
 * The mapping of stored results to drawings. All contents are invented; they have the field names
 * the app stores, flattened by the server ("legs_0_origin") as well as nested.
 */
import { describe, expect, it } from 'vitest';
import { draw, type Parsers } from './draw';
import { childIds, clock, day, money, type Content } from './fields';

const parse: Parsers = {
	sheet: () => ({
		title: 'Budget',
		headers: ['Item', '', 'Cost', 'Paid', 'Note'],
		rows: [['Tent', '', '120 €', 'yes', 'x'], ['', '', '', '', ''], ['Stove', '', '45 €', 'no', 'y']]
	}),
	code: (c) => ({ code: String(c.code), filename: String(c.filename ?? '') })
};
const make = (key: string, content: Content, children: Content[] = []) =>
	draw({ key, content }, children, 'project-1', parse, 'en-GB');
const cells = (key: string, content: Content, children: Content[] = []) =>
	make(key, content, children)?.rows?.map((r) => r.cells);

describe('written signs', () => {
	const table = (body: string[][]) =>
		draw({ key: 'sheets-sheet', content: {} }, [], 'p', { ...parse, sheet: () => ({ title: '**Herbs**', headers: ['Herb', '*Goes with*'], rows: body }) });
	it('shows the words of links, stress and notes in a table, never their signs', () => {
		const picture = table([
			['[Basil](wiki:Basil)', '[Mint](wiki:Mint_(plant)), **sage**'],
			['**[Thyme](wiki:Thyme)**', 'Rosemary[1], sage[^2]'],
			['Chives*', 'https://example.org/chives']
		]);
		expect(picture?.heading).toBe('Herbs');
		expect(picture?.rows?.map((row) => row.cells)).toEqual([
			['Herb', 'Goes with'], ['Basil', 'Mint, sage'], ['Thyme', 'Rosemary, sage'], ['Chives', 'https://example.org/chives']
		]);
	});
	it('shows a title in italics without stars, also one stored without its end', () => {
		const found = cells('app:web:search', { query: 'books' }, [{ title: '*Herbs in Pots* by Ann Example' }, { title: '*The Little Book' }]);
		expect(found).toEqual([['Herbs in Pots by Ann Example'], ['The Little Book']]);
	});
	it('leaves a sum and a file name as they are', () => {
		expect(make('code-code', { code: 'x = 1', filename: '__init__.py' })?.heading).toBe('__init__.py');
		expect(cells('sheets-sheet', {})?.[1]).toEqual(['Tent', '120 €', 'yes']);
		expect(table([['2 * 3', '4*5*6 cm']])?.rows?.[1].cells).toEqual(['2 * 3', '4*5*6 cm']);
	});
});

describe('searches', () => {
	// contract-test: tooling
	it('draws connections as times and prices under their journey', () => {
		const train = (departure: string, arrival: string, total_price: string) => ({
			origin: 'Hamburg Hbf', destination: 'Copenhagen (CPH)', departure, arrival, total_price, currency: 'EUR'
		});
		const picture = make('app:travel:search_connections', { query: 'x' }, [
			train('2026-03-15T08:53:00+01:00', '2026-03-15T13:32:00+01:00', '39'),
			train('2026-03-15T10:53:00+01:00', '2026-03-15T15:32:00+01:00', '64.50')
		]);
		expect(picture).toMatchObject({ layout: 'results', heading: 'Hamburg Hbf → Copenhagen', tint: 'project-1' });
		expect(picture?.rows).toEqual([
			{ cells: ['08:53 – 13:32', '€39'], strong: true },
			{ cells: ['10:53 – 15:32', '€64.50'] }
		]);
	});

	// contract-test: tooling
	it('reads flattened legs the same way', () => {
		const child = {
			legs_0_origin: 'Bonn', legs_0_destination: 'Kiel',
			legs_0_departure: '2026-03-15T06:10:00', legs_0_arrival: '2026-03-15T11:20:00'
		};
		expect(make('app:travel:search_connections', {}, [child])).toMatchObject({ heading: 'Bonn → Kiel' });
		expect(cells('app:travel:search_connections', {}, [child])).toEqual([['06:10 – 11:20']]);
	});

	// contract-test: tooling
	it('gives a title the whole line instead of the address of its site', () => {
		const found = (source: string) => cells('app:images:search', { query: 'cabin' }, [{ title: 'Cabin at the lake', source }]);
		expect(found('example.org')).toEqual([['Cabin at the lake']]);
		expect(found('City archive')).toEqual([['Cabin at the lake', 'City archive']]);
	});

	// contract-test: tooling
	it('draws events with their date first', () => {
		const picture = make('app:events:search', { query: 'Jazz in Berlin' }, [
			{ title: 'Late session', date_start: '2026-03-15T23:30:00+01:00' },
			{ title: 'Open stage' }
		]);
		expect(picture).toEqual({
			layout: 'events', heading: 'Jazz in Berlin', tint: 'project-1',
			rows: [{ cells: ['15 Mar', 'Late session'] }, { cells: ['Open stage'] }]
		});
	});

	it.each([
		['app:travel:search_stays', { name: 'Harbour House', extracted_rate_per_night: 129, currency: 'EUR' }, ['Harbour House', '€129']],
		['app:travel:search_stays', { name: 'Harbour House', rate_per_night: '129 kr' }, ['Harbour House', '129 kr']],
		['app:shopping:search_products', { title: 'Desk lamp', price_amount: 24.9, currency_symbol: '€' }, ['Desk lamp', '24.9 €']],
		['app:shopping:search_products', { title: 'Desk lamp', price: '12,99 €' }, ['Desk lamp', '12,99 €']],
		['app:maps:search', { displayName: 'Corner Bakery', rating: 4.6 }, ['Corner Bakery', '★ 4.6']],
		['app:nutrition:search_recipes', { title: 'Lentil soup', total_time_minutes: 25 }, ['Lentil soup', '25 minutes']],
		['app:web:search', { title: 'How tides work', url: 'https://example.org' }, ['How tides work']],
		['app:jobs:search', { title: 'Carpenter', company: 'Example Works' }, ['Carpenter', 'Example Works']],
		['app:health:search_appointments', { name: 'Practice East', slot_datetime: '2026-03-15T09:20:00+01:00' }, ['15 Mar 09:20', 'Practice East']],
		['app:unknown:search', { name: 'Something' }, ['Something']]
	])('%s', (key, child, expected) => {
		expect(cells(key, {}, [child])).toEqual([expected]);
	});

	// contract-test: tooling
	it('uses results stored inside the search, also grouped ones', () => {
		expect(cells('app:mail:search', { results: [{ subject: 'Keys', from: 'Ada' }] })).toEqual([['Keys', 'Ada']]);
		expect(cells('app:web:search', { results: [{ id: 1, results: [{ title: 'A' }, { title: 'B' }] }] })).toEqual([['A'], ['B']]);
	});

	// contract-test: tooling
	it('names the place of a forecast', () => {
		const picture = make('app:weather:forecast', { location: { name: 'Berlin' } }, [
			{ date: '2026-06-03', temperature_min_c: 13.6, temperature_max_c: 19 },
			{ date: '2026-06-04', temperature_min_c: 12, temperature_max_c: 21 }
		]);
		expect(picture).toMatchObject({ heading: 'Berlin', rows: [{ cells: ['3 Jun', '14° – 19°'] }, { cells: ['4 Jun', '12° – 21°'] }] });
	});

	// contract-test: tooling
	it('draws the forecast of one day like the day itself, never with the words of the search', () => {
		const day = { location_name: 'Berlin', date: '2026-12-27', temperature_min_c: 5, temperature_max_c: 9 };
		const query = 'Berlin weather forecast from 2026-12-27 through 2026-12-27';
		const alone = make('weather-day', day);
		expect(alone).toMatchObject({ layout: 'number', figure: '5° – 9°', heading: 'Berlin, 27 Dec' });
		expect(make('app:weather:forecast', { query, location: 'Berlin' }, [day])).toEqual(alone);
		expect(make('app:weather:forecast', { query }, [day, { ...day, date: '2026-12-28' }])).toMatchObject({ layout: 'events', heading: 'Berlin' });
	});

	// contract-test: tooling
	it('shows at most six results and shortens long names', () => {
		const many = Array.from({ length: 9 }, () => ({ title: 'A very long title that goes on and on about nothing' }));
		const drawn = cells('app:web:search', {}, many);
		expect(drawn).toHaveLength(6);
		expect(drawn?.[0][0].length).toBeLessThanOrEqual(39);
	});

	// contract-test: tooling
	it('has no drawing without a readable result', () => {
		expect(make('app:web:search', { query: 'tides' })).toBeUndefined();
		expect(make('app:web:search', { query: 'tides' }, [{ url: 'https://example.org' }])).toBeUndefined();
		expect(make('app:web:read', { results: [{ title: 'Page' }] })).toBeUndefined();
		expect(make('focus-mode-activation', { focus_mode_name: 'x' })).toBeUndefined();
	});
});

describe('single results', () => {
	// contract-test: tooling
	it('draws a table without its empty columns and rows', () => {
		expect(make('sheets-sheet', {})).toMatchObject({
			layout: 'table', heading: 'Budget',
			rows: [{ cells: ['Item', 'Cost', 'Paid'] }, { cells: ['Tent', '120 €', 'yes'] }, { cells: ['Stove', '45 €', 'no'] }]
		});
	});

	// contract-test: tooling
	it('starts code after imports and file comments', () => {
		const code = '# tool\nimport os\nfrom math import pi\n\ndef area(r):\n\treturn pi * r\n';
		expect(make('code-code', { code, filename: 'area.py' })).toMatchObject({ layout: 'code', heading: 'area.py', code: 'def area(r):\n  return pi * r' });
		expect(make('code-code', { code: 'import os\n' })?.code).toBe('import os');
		expect(make('code-code', { code: '\n \n' })).toBeUndefined();
	});

	// contract-test: tooling
	it('draws a letter, a recipe and a reminder', () => {
		expect(make('mail-email', { subject: 'Rent', receiver: 'Ada', content: 'Hi Ada,\n\nthe keys are here.' })).toMatchObject({
			layout: 'mail', heading: 'Rent', rows: [{ cells: ['Ada'], strong: true }, { cells: ['Hi Ada,'] }, { cells: ['the keys are here.'] }]
		});
		expect(make('nutrition-recipe', { title: 'Soup', ingredients: [{ name: 'Lentils', amount: '200', unit: 'g' }, { amount: '1' }] })).toMatchObject({
			layout: 'recipe', heading: 'Soup', rows: [{ cells: ['Lentils', '200 g'] }]
		});
		expect(make('app:reminder:set-reminder', { prompt: 'Water the plants', trigger_at_formatted: 'Friday 18:00' })).toMatchObject({
			layout: 'text', heading: 'Water the plants', rows: [{ cells: ['Friday 18:00'] }]
		});
	});

	// contract-test: tooling
	it('draws a document from its top, with its headings, paragraphs and points in their order', () => {
		const blocks = [
			{ type: 'heading', text: 'Moving' },
			{ type: 'paragraph', runs: [{ text: 'Start ' }, { text: 'early.' }] },
			{ type: 'heading', text: 'To pack' },
			{ type: 'list', items: ['Boxes', 'Van'] }
		];
		expect(make('docs-doc', { docx_model: { blocks } })).toMatchObject({
			layout: 'document',
			heading: 'Moving',
			rows: [{ cells: ['Start early.'] }, { cells: ['To pack'], strong: true }, { cells: ['• Boxes'] }, { cells: ['• Van'] }]
		});
		expect(make('docs-doc', { docx_model: { blocks: blocks.slice(0, 2) } })).toMatchObject({ layout: 'document', rows: [{ cells: ['Start early.'] }] });
	});

	// contract-test: tooling
	it('draws an app without a stored picture by its name', () => {
		expect(make('code-application', { name: 'Focus timer', framework: 'svelte' })).toMatchObject({ layout: 'app', heading: 'Focus timer' });
		expect(make('code-application', {})).toBeUndefined();
	});

	// contract-test: tooling
	it('draws one journey with its stops', () => {
		const leg = (a: string, at: string, b: string, bt: string) => ({
			departure_station: a, departure_time: `2026-03-15T${at}:00`, arrival_station: b, arrival_time: `2026-03-15T${bt}:00`
		});
		const content = { legs: [{ segments: [leg('Bonn', '06:10', 'Köln', '06:40'), leg('Köln', '07:00', 'Kiel', '11:20')] }], departure: '2026-03-15T06:10:00', total_price: 49, currency: 'EUR' };
		expect(make('travel-connection', content)).toMatchObject({
			layout: 'route', heading: '15 Mar · €49',
			rows: [{ cells: ['Bonn', '06:10'] }, { cells: ['Köln', '07:00'] }, { cells: ['Kiel', '11:20'] }]
		});
		expect(make('travel-connection', { origin: 'Bonn' })).toBeUndefined();
	});

	// contract-test: tooling
	it('draws a short calculation as a figure', () => {
		expect(make('app:math:calculate', { results: [{ expression: '19% of 240', result: '45.6' }] })).toMatchObject({ layout: 'number', figure: '45.6', heading: '19% of 240' });
	});

	// contract-test: tooling
	it('draws a calendar entry between its neighbours', () => {
		expect(make('calendar-event', {
			primary_event: { title: 'Dentist', start: '2026-03-15T09:20:00+01:00' }, context_events: [{ title: 'Lunch', start: '2026-03-15T12:00:00+01:00' }]
		})).toMatchObject({ layout: 'events', heading: '15 Mar', rows: [{ cells: ['09:20', 'Dentist'], strong: true }, { cells: ['12:00', 'Lunch'] }] });
	});

	// contract-test: tooling
	it('draws the thoughts around the centre of a mind map', () => {
		const nodes = [{ id: 'r', label: 'Garden', children: ['a', 'gone'] }, { id: 'a', label: 'Herbs' }];
		expect(make('mindmaps-mindmap', { model: { rootId: 'r', nodes } })).toMatchObject({ heading: 'Garden', rows: [{ cells: ['Herbs'] }] });
	});
});

describe('fields', () => {
	// contract-test: tooling
	it('reads ids, days and prices', () => {
		expect(childIds({ embed_ids: 'a|b||' })).toEqual(['a', 'b']);
		expect(childIds({ embed_ids: ['a', 3] })).toEqual(['a']);
		expect(day('2026-01-01', 'en-GB')).toBe('1 Jan');
		expect(day('soon')).toBe('');
		expect(clock('2026-01-01')).toBe('');
		expect(money(12, '')).toBe('');
	});
});
