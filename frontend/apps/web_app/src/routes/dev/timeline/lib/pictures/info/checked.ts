/**
 * Data for a picture that comes from the server, checked on this device before it is drawn: one of
 * the forms in shared/config/answer_picture.schema.json that a template draws, and nothing besides
 * the fields described there. What does not fit is no picture; it is never repaired here.
 */
import description from '../../../../../../../../../../shared/config/answer_picture.schema.json';
import { templateOf } from './registry';
import type { InfoPicture } from './types';

/** The parts of the description language that the file uses. */
export interface Rule {
	type?: string;
	const?: unknown;
	enum?: unknown[];
	required?: string[];
	properties?: Record<string, Rule>;
	additionalProperties?: boolean;
	items?: Rule;
	minItems?: number;
	maxItems?: number;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
	minimum?: number;
	maximum?: number;
	oneOf?: Rule[];
}
/** Words that say nothing about what is allowed. */
const SILENT = ['title', 'description', 'readOnly'];
export const KNOWN = [...SILENT, 'type', 'const', 'enum', 'required', 'properties', 'additionalProperties', 'items', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'oneOf'];

/** Read as plain data: the type made from the file names the fields of each form, not the rule itself. */
const FORMS = description.oneOf as unknown as Rule[];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const within = (size: number, least = 0, most = Infinity): boolean => size >= least && size <= most;

function hasType(value: unknown, type: string): boolean {
	if (type === 'object') return isObject(value);
	if (type === 'array') return Array.isArray(value);
	if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
	if (type === 'integer') return Number.isInteger(value);
	return typeof value === type;
}

/** Whether the value is as the rule says. A rule with a word that is not known here allows nothing. */
export function fits(value: unknown, rule: Rule): boolean {
	if (Object.keys(rule).some((word) => !KNOWN.includes(word))) return false;
	if (rule.type !== undefined && !hasType(value, rule.type)) return false;
	if (rule.const !== undefined && value !== rule.const) return false;
	if (rule.enum && !rule.enum.includes(value)) return false;
	if (rule.oneOf && rule.oneOf.filter((one) => fits(value, one)).length !== 1) return false;
	if (typeof value === 'string') return within([...value].length, rule.minLength, rule.maxLength) && (!rule.pattern || new RegExp(rule.pattern, 'u').test(value));
	if (typeof value === 'number') return within(value, rule.minimum ?? -Infinity, rule.maximum);
	if (Array.isArray(value)) return within(value.length, rule.minItems, rule.maxItems) && value.every((item) => !rule.items || fits(item, rule.items));
	if (!isObject(value)) return true;
	const fields = rule.properties ?? {};
	return (
		(rule.required ?? []).every((name) => Object.hasOwn(value, name)) &&
		Object.entries(value).every(([name, part]) => (Object.hasOwn(fields, name) ? fits(part, fields[name]) : rule.additionalProperties !== false))
	);
}

/** The picture, or nothing when a template does not know it or its data is not as described. */
export function checkedPicture(data: unknown): InfoPicture | undefined {
	if (!isObject(data) || typeof data.template !== 'string' || !templateOf(data.template)) return undefined;
	const form = FORMS.find((one) => one.properties?.template?.const === data.template);
	return form && fits(data, form) ? (data as unknown as InfoPicture) : undefined;
}
