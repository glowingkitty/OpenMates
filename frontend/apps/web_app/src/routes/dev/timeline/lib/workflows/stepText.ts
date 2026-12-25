/**
 * The one plain line under a workflow step (prototype: "Next trip in your calendar"), from the
 * step's real settings: what is searched, asked or written. Time zones, units, ids and other
 * settings of the machine are left out; a value of an earlier step stands there by its name.
 */
import type { WorkflowNode } from '@repo/ui';
import { isAskAi, isMessage } from '@openmates/ui/src/components/workflows/workflowBuilder';
import { valueEntries } from '@openmates/ui/src/components/workflows/workflowValuePresentation';
import { spoken, words } from './plainText';

const rec = (v: unknown): Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The line of a step; empty when its settings say nothing in words. */
export function stepText(node: WorkflowNode): string {
	const config = rec(node.config);
	const input = rec(config.input);
	if (isAskAi(node)) return spoken(str(input.prompt) || str(input.question) || str(input.message));
	if (isMessage(node)) return spoken(str(config.message));
	if (node.type === 'app_skill_action') return [...new Set(words(input, '', valueEntries))].join(', ');
	return '';
}

/** What a tested step brought, as far as it is a sentence; names and values of the machine are not. */
export function resultText(output: Record<string, unknown> | undefined): string {
	if (!output) return '';
	const said = str(output.answer) || str(output.summary);
	if (said) return said;
	return Object.values(output)
		.filter((value): value is string => typeof value === 'string' && /\p{L}\S*\s+\S*\p{L}/u.test(value))
		.join('\n');
}
