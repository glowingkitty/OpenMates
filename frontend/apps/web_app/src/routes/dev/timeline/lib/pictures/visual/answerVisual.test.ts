import { describe, expect, it, vi } from 'vitest';
import definition from '../../../../../../../../../../shared/config/answer_picture.schema.json';
import { renderAnswerPicture } from './answerVisual';
import { computeClocks, computeSum } from './compute';
import { EVERYDAY_PICTURES } from './everydayPictures.fixture';

const HOSTILE = `"><img src=x onerror=1>'`;
const render = (picture: unknown, more = {}) => renderAnswerPicture({ picture, seed: 'chat-1', ...more });
const forms = definition.oneOf as { title: string; description: string }[];

/** The same data with every free text replaced. */
function withText(value: unknown, text: string, key = ''): unknown {
	if (Array.isArray(value)) return value.map((item) => withText(item, text, key));
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, withText(item, text, name)]));
	}
	const fixed = ['template', 'lang', 'tone', 'op', 'show', 'shape', 'date', 'zone', 'time', 'emoji'];
	return typeof value === 'string' && !fixed.includes(key) ? text : value;
}

describe('the picture of an answer', () => {
	// contract-test: tooling
	it.each(EVERYDAY_PICTURES)('draws "$question" with its own template', ({ picture }) => {
		const drawn = render(picture);
		expect(drawn?.template).toBe(picture.template);
		expect(drawn?.html).not.toMatch(/undefined|NaN|Infinity|<script|https?:/);
		expect(drawn?.alt.length).toBeGreaterThan(5);
	});

	// contract-test: tooling
	it('has an example for each of the thirteen templates', () => {
		expect(new Set(EVERYDAY_PICTURES.map((row) => row.picture.template))).toEqual(new Set(forms.map((form) => form.title)));
		expect(forms).toHaveLength(13);
	});

	// contract-test: tooling
	it('gives the same picture for the same data and chat', () => {
		const { picture } = EVERYDAY_PICTURES[3];
		expect(render(picture)).toEqual(render(JSON.stringify(picture)));
	});

	// contract-test: tooling
	it('never lets text become markup', () => {
		for (const { picture } of EVERYDAY_PICTURES) {
			for (const text of [HOSTILE, `&'"<b>`, `$&$1`]) {
				const drawn = render(withText(picture, text));
				expect(drawn?.html ?? '').not.toMatch(/<img|<b>/);
			}
		}
	});

	// contract-test: tooling
	it('marks a letter without touching escaped characters', () => {
		const side = { word: `3 & 3'`, mark: '3', means: 'x', ex: `it's $& 39`, exMark: '39' };
		const drawn = render({ template: 'versus', lang: 'en', a: side, b: side });
		expect(drawn?.html).toContain('3</span> &#38; 3&#39;');
		expect(drawn?.html).toContain('it&#39;s $&#38; <span');
	});

	// contract-test: tooling
	it('never cuts a year and shows a symbol where no photo is', () => {
		const data = { template: 'date', lang: 'de', year: '1000 v. Chr.', years: [{ y: '1200 v. Chr.', t: 'Anfang' }, { y: '1000 v. Chr.', t: 'Ende' }] };
		const html = render(data)?.html ?? '';
		expect(html.match(/ v\. Chr\./g)).toHaveLength(3);
		expect(html).toContain('⏳');
		const wide = render({ ...data, years: [{ y: 'MMMMMMMMMMMMMM', t: 'Anfang' }, data.years[1]] })?.html ?? '';
		expect(wide).toContain('1000 v. Chr.');
		expect(wide).not.toMatch(/MMM|Ende/);
	});

	// contract-test: tooling
	it('takes a photo only from the app, never from the data', () => {
		const picture = { template: 'fact', lang: 'en', fact: 'Goethe' };
		const url = 'data:image/webp;base64,AAAA';
		expect(render({ ...picture, photo: url })?.html).not.toMatch(/data-photo|AAAA/);
		expect(render(picture, { photo: { url, source: 'Wikipedia' } })?.html).toContain('Wikipedia');
		for (const bad of [`https://example.org/a.jpg`, `data:image/svg+xml;base64,AAAA`, `data:image/png;base64,AA');x:url('`]) {
			expect(render(picture, { photo: { url: bad } })?.html).not.toContain('data-photo');
		}
	});

	// contract-test: tooling
	it('falls to the simplest template when data is wrong or missing', () => {
		expect(render({ template: 'date', lang: 'en', year: '1989', years: [{ y: 1961, t: 'built' }] })?.template).toBe('fact');
		const warning = render({ template: 'yesno', lang: 'en', tone: 'red', answer: 'No.', why: 'x', action: 'Call a vet.' });
		expect(warning?.template).toBe('fact');
		expect(warning?.alt).toContain('Call a vet.');
		for (const nothing of [null, '', '{', 7, [], { template: 'rank', lang: 'en', title: 'x', rows: [] }, { template: 'nope' }]) {
			expect(render(nothing)).toBeNull();
		}
	});

	// contract-test: tooling
	it('never cuts what to do in a warning', () => {
		const action = 'Rufen Sie sofort den Giftnotruf an und halten Sie die Packung bereit.';
		const drawn = render({ template: 'yesno', lang: 'de', tone: 'bad', answer: 'Nein.', why: 'Es ist giftig.', action, also: 'Wasser ist in Ordnung' });
		expect(drawn?.alt).toContain(action);
	});

	// contract-test: tooling
	it('shows a phrase that is too long for blocks as one sentence', () => {
		const part = { o: 'Entschuldigungen', s: 'ent-SHOOL-di-goong', m: 'apologies' };
		const drawn = render({ template: 'phrase', lang: 'en', title: 'Apologies', parts: [part, part, part, part, part] });
		expect(drawn).toMatchObject({ template: 'fact', alt: expect.stringMatching(/^Apologies.*Entschuldigungen Entschuldigungen/) });
		const less = render({ template: 'phrase', lang: 'en', title: 'Apologies', parts: [part, part, part, { ...part, o: 'Entschuldigung' }] });
		expect(less?.alt ?? '').toMatch(/Entschuldigung/);
	});

	// contract-test: tooling
	it('survives a mistake inside a template', () => {
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const crash = vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(() => { throw new RangeError('x'); });
		const drawn = render(EVERYDAY_PICTURES[3].picture);
		crash.mockRestore();
		quiet.mockRestore();
		expect(drawn).toMatchObject({ template: 'fact', alt: expect.stringContaining('About a quarter') });
	});
});

describe('what the app calculates', () => {
	// contract-test: tooling
	it('adds tips, splits rent and converts degrees', () => {
		expect(computeSum([{ t: 'Food', n: 48 }, { t: 'Tip', n: 15, op: 'percent' }], 'en', 2, 1)).toMatchObject({ total: '55.20', marked: '7.20' });
		expect(computeSum([{ t: 'Rent', n: 1260 }, { t: 'People', n: 3, op: 'divide' }], 'de')).toMatchObject({ total: '420', rows: [{ v: '1.260' }, { v: '÷ 3' }] });
		expect(computeSum([{ t: 'F', n: 350 }, { t: '-', n: 32, op: 'subtract' }, { t: 'x', n: 5, op: 'times' }, { t: ':', n: 9, op: 'divide' }], 'en', 0)?.total).toBe('177');
		expect(computeSum([{ t: 'a', n: 0.1 }, { t: 'b', n: 0.2 }], 'en')?.total).toBe('0.30');
		expect(computeSum([{ t: 'a', n: 1 }, { t: 'b', n: 0, op: 'divide' }], 'en')).toBeNull();
	});

	// contract-test: tooling
	it('knows the time elsewhere, in winter, in summer and across midnight', () => {
		const berlin = (time: string) => ({ place: 'Berlin', zone: 'Europe/Berlin', time });
		const to = (time: string, zone: string, date: string) => computeClocks(berlin(time), { place: 'x', zone }, date, 'en');
		expect(to('15:00', 'Asia/Tokyo', '2026-12-24')).toMatchObject({ b: { time: '23:00' }, diff: '+8 h' });
		expect(to('15:00', 'Asia/Tokyo', '2026-07-01')).toMatchObject({ b: { time: '22:00' }, diff: '+7 h' });
		expect(to('18:00', 'America/New_York', '2026-12-24')).toMatchObject({ b: { time: '12:00' }, diff: '−6 h' });
		expect(to('9:00', 'Australia/Sydney', '2026-12-24')).toMatchObject({ b: { time: '19:00' }, diff: '+10 h' });
		expect(to('20:00', 'Asia/Kolkata', '2026-12-24')).toMatchObject({ b: { time: '0:30', day: 'tomorrow' }, diff: '+4:30 h' });
		expect(to('9:00', 'Moon/Crater', '2026-12-24')).toBeNull();
	});
});
