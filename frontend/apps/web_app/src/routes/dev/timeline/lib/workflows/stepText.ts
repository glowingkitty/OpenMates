/**
 * The one plain line under a workflow step (prototype: "Next trip in your calendar"), from the
 * step's real settings: what is searched, asked or written. Time zones, units, ids and other
 * settings of the machine are left out; a value of an earlier step stands there by its name.
 */
import type { WorkflowNode } from '@repo/ui';
import { isAskAi, isMessage } from '@openmates/ui/src/components/workflows/workflowBuilder';
import { valueEntries } from '@openmates/ui/src/components/workflows/workflowValuePresentation';

/** Settings nobody would say aloud. */
const TECHNICAL = /^(time_?zone|tz|lang(uage)?s?|locale|country(_code)?|units?|formats?|providers?|currency|sort(_by)?|order|mode)$/;
/** A number, date or address of the machine ("2026-12-25T07:00", "best_match") instead of words. */
const CODE = /^(\d[\d\W]*(T[\d:.]+Z?)?|[a-z0-9]+(_[a-z0-9]+)+)$/;

const rec = (v: unknown): Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** "rain summary" from "steps.forecast.rain_summary" or "$nodes.forecast.output.rain_summary". */
const nameOf = (path: string): string => (path.trim().split('.').at(-1) ?? '').replace(/_/g, ' ');

/** The text with every reference to an earlier step replaced by the name of what it brings. */
export const spoken = (text: string): string =>
	text
		.replace(/\{\{([^}]*)\}\}/g, (_, path: string) => nameOf(path))
		.replace(/\$nodes(\.\w+)+/g, nameOf)
		.replace(/\s+/g, ' ')
		.trim();

/** Every text a person would have entered, in the order of the settings, each once. */
function words(value: unknown, key = ''): string[] {
	if (TECHNICAL.test(key)) return [];
	if (typeof value === 'string') {
		const text = spoken(value);
		return text && !CODE.test(value.trim()) ? [text] : [];
	}
	if (Array.isArray(value)) return value.flatMap((entry) => words(entry, key));
	return valueEntries(value).flatMap(([name, entry]) => words(entry, name));
}

/** The line of a step; empty when its settings say nothing in words. */
export function stepText(node: WorkflowNode): string {
	const config = rec(node.config);
	const input = rec(config.input);
	if (isAskAi(node)) return spoken(str(input.prompt) || str(input.question) || str(input.message));
	if (isMessage(node)) return spoken(str(config.message));
	if (node.type === 'app_skill_action') return [...new Set(words(input))].join(', ');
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
