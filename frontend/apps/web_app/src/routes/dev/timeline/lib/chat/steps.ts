/**
 * One step of an answer in a plain sentence ("Found 9 connections", "Got the text of the video").
 * A step is a real skill call or one thing the answer made; a single result of a search is none.
 * The sentence says only what the stored call shows: a number is the number of results kept, and a
 * skill without a sentence of its own is named by its app. Pure, so that every case can be tested.
 */
import { S } from './stepStrings';

export type StepState = 'running' | 'done' | 'failed';

export interface StepCall {
	app: string;
	skill: string;
	state: StepState;
	/** The decoded embed of the call. */
	content: Record<string, unknown>;
	/** Name of the app as the person knows it. */
	appName: string;
}

/** Things an answer makes, by the kind of embed that holds them. */
export type MadeKind = keyof typeof S.made;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Some lists are stored as one string of ids. */
function lengthOf(list: unknown): number | undefined {
	if (Array.isArray(list)) return list.length;
	if (typeof list !== 'string') return undefined;
	return list.split(/[|,]/).filter((id) => id.trim()).length;
}

/** How many results the search kept; undefined when the call does not say. */
export function keptResults(content: Record<string, unknown>): number | undefined {
	const kept = lengthOf(content.embed_ids) ?? lengthOf(content.results);
	if (kept !== undefined) return kept;
	return typeof content.result_count === 'number' ? content.result_count : undefined;
}

const LONGEST_QUERY = 60;
function queryOf(content: Record<string, unknown>): string {
	const query = text(content.query);
	return query.length > LONGEST_QUERY ? `${query.slice(0, LONGEST_QUERY - 1).trimEnd()}…` : query;
}

const keyOf = (call: StepCall): string => `${call.app}.${call.skill.replaceAll('-', '_')}`;

export function stepSentence(call: StepCall): string {
	const key = keyOf(call);
	const { content } = call;
	const query = queryOf(content);
	if (call.state === 'failed') return S.failed(call.appName);
	if (call.state === 'running') return S.running[key] ?? (query ? S.searchingFor(query) : S.using(call.appName));

	const fixed = S.done[key];
	if (fixed) return fixed;
	if (key === 'weather.forecast') {
		const place = text(content.location) || text(content.location_name);
		return place ? S.forecastFor(place) : S.forecast;
	}
	const noun = S.found[key];
	const kept = keptResults(content);
	if (noun && kept !== undefined) return S.foundCount(kept, noun[0], noun[1]);
	if (query) return S.searchedFor(query);
	return S.used(call.appName);
}

export const madeSentence = (kind: MadeKind, state: StepState): string =>
	state === 'failed' ? S.failed(S.made[kind][2]) : S.made[kind][state === 'running' ? 0 : 1];

export const remembered = (count: number): string => S.remembered(count);
export const helperChatsStep = (count: number): string => S.helperChats(count);
