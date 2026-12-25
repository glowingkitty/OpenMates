// contract-test-file: tooling
/** A step says in words what it searches, asks or writes, and nothing of the machine's settings. */
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowNode } from '@repo/ui';
import { resultText, spoken, stepText } from './stepText';
import { stepFace } from './words';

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
	expect(spoken('Costs $5 {today}')).toBe('Costs $5 {today}');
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
