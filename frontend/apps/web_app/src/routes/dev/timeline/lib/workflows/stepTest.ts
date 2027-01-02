/**
 * Which steps of a workflow offer "Test this step": the app steps the server lets be tested by
 * themselves (`test_workflow_step` in routes/workflows.py), by its own list of app skills. A
 * trigger, a message and a check have no such button, as in the current editor.
 */
import type { WorkflowNode } from '@repo/ui';
import type { Capability } from '@openmates/ui/src/components/workflows/workflowBuilder';

/** The shared type leaves out what a skill does; the server sends it. */
export type SkillCapability = Capability & { metadata: { workflow?: { effect?: string } } };

/** Ids ("weather.forecast") of the skills that only read something and may be tested. */
export function testableSkills(capabilities: SkillCapability[]): string[] {
	return capabilities
		.filter(({ enabled, metadata: { workflow } }) => enabled && workflow?.test_allowed === true && workflow.effect === 'read')
		.map((c) => c.id);
}

export const mayTest = (node: WorkflowNode, testable: string[]): boolean =>
	node.type === 'app_skill_action' && testable.includes(`${String(node.config?.app_id)}.${String(node.config?.skill_id)}`);
