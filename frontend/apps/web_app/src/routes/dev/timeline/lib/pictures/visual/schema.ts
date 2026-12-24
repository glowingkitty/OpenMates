/**
 * Checks picture data against `shared/config/answer_picture.schema.json`, the one definition that the
 * server validates with too. Only the few keywords that file uses are supported; an unknown keyword
 * is an error, so the two sides cannot drift apart unnoticed.
 */
import definition from '../../../../../../../../../../shared/config/answer_picture.schema.json';

type Schema = Record<string, unknown>;
const NOTES = new Set(['title', 'description', '$schema', 'readOnly']);

function valid(schema: Schema, value: unknown): boolean {
	return Object.entries(schema).every(([keyword, rule]) => NOTES.has(keyword) || check(keyword, rule, value, schema));
}

function check(keyword: string, rule: unknown, value: unknown, schema: Schema): boolean {
	const record = value as Record<string, unknown>;
	switch (keyword) {
		case 'type':
			if (rule === 'array') return Array.isArray(value);
			if (rule === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
			if (rule === 'integer') return Number.isInteger(value);
			return rule === 'number' ? Number.isFinite(value) : typeof value === rule;
		case 'const': return value === rule;
		case 'enum': return (rule as unknown[]).includes(value);
		case 'minLength': return typeof value === 'string' && value.trim().length >= (rule as number);
		case 'maxLength': return typeof value === 'string' && [...value].length <= (rule as number);
		case 'pattern': return typeof value === 'string' && new RegExp(rule as string).test(value);
		case 'minimum': return (value as number) >= (rule as number);
		case 'maximum': return (value as number) <= (rule as number);
		case 'minItems': return Array.isArray(value) && value.length >= (rule as number);
		case 'maxItems': return Array.isArray(value) && value.length <= (rule as number);
		case 'items': return Array.isArray(value) && value.every((item) => valid(rule as Schema, item));
		case 'required': return (rule as string[]).every((key) => Object.hasOwn(record ?? {}, key));
		case 'properties': return Object.entries(rule as Record<string, Schema>).every(([key, part]) =>
			!Object.hasOwn(record ?? {}, key) || valid(part, record[key]));
		case 'additionalProperties': return Object.keys(record ?? {}).every((key) => Object.hasOwn(schema.properties as Schema, key));
		default: throw new Error(`Unsupported keyword in the answer picture schema: ${keyword}`);
	}
}

export type PictureData = Record<string, unknown> & { template: string; lang: string };

/** The data when it is exactly one of the known forms, else null. */
export function readPictureData(value: unknown): PictureData | null {
	const wanted = (value as Schema | null)?.template;
	const form = (definition.oneOf as Schema[]).find((item) => (item.properties as Record<string, Schema>).template.const === wanted);
	return form && valid(form, value) ? (value as PictureData) : null;
}
