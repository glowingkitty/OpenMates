// contract-test-file: tooling
/** A step says in words what it searches, asks or writes, and nothing of the machine's settings. */
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowNode } from '@repo/ui';
import { nameOf, plain, spoken } from './plainText';
import { resultText, stepText } from './stepText';
import { branchesOf, stepFace } from './words';

// The app's real helpers: the unit tests do not know the package's own name.
vi.mock('@openmates/ui/src/components/workflows/workflowBuilder', () => import('../../../../../../../../packages/ui/src/components/workflows/workflowBuilder'));
vi.mock('@openmates/ui/src/components/workflows/workflowValuePresentation', () =>
	import('../../../../../../../../packages/ui/src/components/workflows/workflowValuePresentation')
);

const node = (type: string, config: Record<string, unknown>, title?: string): WorkflowNode => ({ id: 'n', type, config, title }) as unknown as WorkflowNode;
const skill = (input: Record<string, unknown>): WorkflowNode => node('app_skill_action', { app_id: 'weather', skill_id: 'forecast', input });

describe('the line of an app step', () => {
	it.each([
		[{ location: 'Berlin', days: 1, timezone: 'Europe/Berlin' }, 'Berlin'],
		[{ requests: [{ query: 'jazz concerts', location: 'Hamburg' }, { query: 'open air', location: 'Hamburg' }] }, 'jazz concerts, Hamburg, open air'],
		[{ query: 'news about {{steps.pick.main_topic}}', sort_by: 'newest first', provider: 'Some search' }, 'news about main topic'],
		[{ start: '2026-12-25T07:00:00Z', date: '2026-12-25', kind: 'best_match', language: 'en', days: 3 }, ''],
		[{ place: '$nodes.trip.output.arrival_city' }, 'arrival city'],
		[{}, '']
	])('%o', (input, line) => expect(stepText(skill(input))).toBe(line));
});

it('names what an earlier step brings instead of its address', () => {
	expect(spoken('Berlin weather: {{steps.forecast.rain_summary}}')).toBe('Berlin weather: rain summary');
	expect(spoken('Costs $5 {today}')).toBe('Costs $5 today');
});

it.each([
	['{{ $nodes.search_news.output.articles }}', 'articles'],
	['Sum up {{ $nodes.search-news.output }} for {{trigger.first_name}}', 'Sum up search news for first name'],
	['{{clock.now | plus_days: 1}}', 'now'],
	['$items.event.start_date', 'start date'],
	['trigger.body', 'body'],
	['Pull the trigger.', 'Pull the trigger.']
])('%s never stands there raw', (raw, words) => expect(spoken(raw)).toBe(words));

it.each([
	['one bracket', 'Weather in {location} for {user.first_name}', 'Weather in location for first name'],
	['a template of the kind ${…}', 'Hello ${name}!', 'Hello name!'],
	['a filter with brackets', '{{ trigger.body | default: "}" }} arrived', 'body arrived'],
	['cut off in the middle of a name', 'Sum up {{ $nodes.search_news.outp', 'Sum up search news'],
	['cut off with dots', 'Sum up {{ steps.forecast.rain_su…', 'Sum up forecast'],
	['cut off at its start', 'Sum up {{ $no', 'Sum up'],
	['cut off before its last bracket', 'Sum up {{ steps.forecast.rain_summary }', 'Sum up rain summary'],
	['cut off in its filter', 'From {{ clock.now | plus_da', 'From now'],
	['whole program text', '{"query":"jazz concerts","timezone":"Europe/Berlin","limit":5}', 'jazz concerts'],
	['a list', '[{"query":"jazz {{steps.pick.city}}"},{"query":"open air"}]', 'jazz city, open air'],
	['program text in a sentence', 'Search for {"query": "jazz \\"live\\"", "tags": ["open air"]} every week.', 'Search for jazz "live", open air every week.'],
	['program text cut off', '{"query":"jazz concerts","place":{"city":"Hambu', 'jazz concerts, Hambu'],
	['program text without words', '{"limit":5}', ''],
	['a lonely bracket', 'Weather } today {', 'Weather today'],
	['ordinary words', 'Berlin [centre]: 5 of 7 (see "notes")', 'Berlin [centre]: 5 of 7 (see "notes")']
])('%s', (_kind, raw, words) => {
	expect(spoken(raw)).toBe(words);
	expect(spoken(words), 'a second reading changes nothing').toBe(words);
});
it('a result keeps its lines', () => expect(plain('Rain at {{steps.forecast.start}}\n- Take an umbrella')).toBe('Rain at start\n- Take an umbrella'));

describe('no text of a step shows the address of a value', () => {
	const raw = '{{ $nodes.search_news.output.articles }}';
	const check = (predicate: Record<string, unknown>): string => stepFace(node('decision', { predicate })).main;
	it.each([
		node('app_skill_action', { app_id: 'ai', skill_id: 'ask', input: { prompt: raw } }, raw),
		node('app_skill_action', { app_id: 'news', skill_id: 'search', input: { query: raw } }, raw),
		node('send_chat_message', { title: raw, message: raw }),
		node('decision', { mode: 'ai', question: `Is ${raw} new?` }),
		node('decision', { predicate: { left: raw, op: 'eq', right: raw } }),
		node('something_new', {}, raw)
	])('$type', (step) => {
		const { small, main, extra } = stepFace(step);
		expect(`${small} ${main} ${extra ?? ''}`).not.toMatch(/[{}$]|output|search_news/);
		expect(main).not.toBe('');
	});
	it('a check still asks its question', () => {
		expect(check({ left: raw, op: 'eq', right: true })).toBe('Articles?');
		expect(check({ left: '$nodes.forecast.output.rain_expected', op: 'eq', right: true })).toBe('Rain expected?');
	});
	it('the ways after a check', () => {
		const step = node('decision', { mode: 'ai', options: [{ id: 'a', label: raw }, { id: 'b', label: 'Later' }] });
		const graph = { nodes: [step], edges: [], trigger_node_id: 'n' } as unknown as Parameters<typeof branchesOf>[0];
		for (const { label } of branchesOf(graph, step)) expect(label).not.toMatch(/[{}$]/);
	});
	it('names the step where all it brings is meant', () => expect(nameOf('$nodes.search_news.output')).toBe('search news'));
});

it('a message step stands there with its own title and text', () => {
	const face = stepFace(node('send_chat_message', { title: 'Rain today', message: 'Berlin weather: {{steps.forecast.rain_summary}}' }));
	expect([face.small, face.main, face.extra]).toEqual(['Send message', 'Rain today', 'Berlin weather: rain summary']);
});

it('a daily time says it all in its one sentence', () => {
	// Set in the zone of this machine, so the time reads as it was set wherever the test runs.
	const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const face = stepFace(node('schedule_trigger', { schedule: { type: 'daily', time: '07:00', timezone } }));
	expect([face.main, face.extra]).toEqual(['Every day, 7:00', undefined]);
});

it.each([
	[{ rain_expected: true, days: 1, rain_summary: 'Rain is forecast today: 16:00–18:00', timezone: 'Europe/Berlin' }, 'Rain is forecast today: 16:00–18:00'],
	[{ answer: 'Three results.', status: 'completed' }, 'Three results.'],
	[{ rain_expected: true, status: 'completed' }, ''],
	[undefined, '']
])('a tested step shows sentences only: %o', (output, text) => expect(resultText(output)).toBe(text));
