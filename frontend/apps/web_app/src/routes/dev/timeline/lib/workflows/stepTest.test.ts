// contract-test-file: tooling
/** "Test this step" stands only on steps the server really tests. */
import { describe, expect, it } from 'vitest';
import type { WorkflowNode } from '@repo/ui';
import { mayTest, testableSkills, type SkillCapability } from './stepTest';

const skill = (id: string, workflow: SkillCapability['metadata']['workflow'], enabled = true): SkillCapability => ({
	id,
	type: 'app_skill',
	enabled,
	title: id,
	metadata: { workflow }
});
const node = (type: string, config: Record<string, unknown> = {}): WorkflowNode => ({ id: 'n', type, config }) as WorkflowNode;
const app = (app_id: string, skill_id: string): WorkflowNode => node('app_skill_action', { app_id, skill_id });

const testable = testableSkills([
	skill('weather.forecast', { test_allowed: true, effect: 'read' }),
	skill('ai.ask', { test_allowed: true, effect: 'read' }),
	skill('audio.generate', { test_allowed: true, effect: 'generate' }),
	skill('web.read', { test_allowed: false, effect: 'read' }),
	skill('news.search', { test_allowed: true, effect: 'read' }, false),
	skill('old.skill', undefined)
]);

describe('mayTest', () => {
	it('offers app steps that only read something', () => {
		expect(testable).toEqual(['weather.forecast', 'ai.ask']);
		expect(mayTest(app('weather', 'forecast'), testable)).toBe(true);
		expect(mayTest(app('ai', 'ask'), testable)).toBe(true);
	});
	it.each([['audio', 'generate'], ['web', 'read'], ['news', 'search'], ['old', 'skill'], ['un', 'known']])('offers nothing on %s.%s', (a, s) => {
		expect(mayTest(app(a, s), testable)).toBe(false);
	});
	it.each(['schedule_trigger', 'manual_trigger', 'check', 'decision', 'send_chat_message', 'for_each'])('offers nothing on a step of type %s', (type) => {
		expect(mayTest(node(type), testable)).toBe(false);
	});
	it('offers nothing while the list is not known', () => {
		expect(mayTest(app('weather', 'forecast'), [])).toBe(false);
	});
});
