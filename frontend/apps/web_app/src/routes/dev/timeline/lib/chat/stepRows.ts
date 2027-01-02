/**
 * The steps of one answer, read from the calls and made things its text refers to: one step is one
 * real skill call or one created thing. What a step found is read only when the list is open, a
 * few entries each, through the timeline's slow queue.
 */
import { normalizeEmbedType } from '@openmates/ui/src/data/embedRegistry.generated';
import {
	decodeToonContent,
	extractEmbedReferences,
	resolveEmbed,
	type EmbedData
} from '@openmates/ui/src/services/embedResolver';
import { openEmbed } from '../card/result';
import { VISUAL_KINDS } from '../core/types';
import { childIds, records, text, type Content } from '../pictures/results/fields';
import { opens, readFound } from './readFound';
import { foundOf, type StepFound } from './stepFound';
import { keptResults, madeSentence, stepSentence, type MadeKind, type StepState } from './steps';
import type { ThreadMessage } from './thread.svelte';

export interface StepRow {
	id: string;
	/** Stored kind of the embed, needed to open it. */
	type: string;
	app: string;
	skill: string;
	state: StepState;
	sentence: string;
	/** The current app has a full view for it, so the step can be tapped. */
	opens: boolean;
	content: Content;
}

export interface Steps {
	rows: StepRow[];
	/** Everything the answer names was read, so no rows means that it has no steps. */
	known: boolean;
}

export interface StepFinds {
	shown: StepFound[];
	/** How many more there are than those shown. */
	more: number;
}

/** App and sentence of the things an answer makes, by the first part of their kind. `drawn`: it can be a page or chart. */
const MADE: Record<string, { app: string; kind: MadeKind; drawn?: true }> = {
	docs: { app: 'docs', kind: 'document' },
	sheets: { app: 'sheets', kind: 'table' },
	slides: { app: 'slides', kind: 'slides' },
	code: { app: 'code', kind: 'code', drawn: true },
	diagrams: { app: 'diagrams', kind: 'diagram', drawn: true }
};

const isCall = (type: string): boolean => /^app[-_]skill[-_]use$/.test(type);
const madeOf = (type: string): (typeof MADE)[string] | undefined => MADE[normalizeEmbedType(type).split('-')[0]];

/** The answer's own words already say that it has steps, before any of them is read. What may be only its picture does not count yet. */
export const hasSteps = (message: ThreadMessage): boolean =>
	extractEmbedReferences(message.content).some((ref) => {
		const made = madeOf(ref.type);
		return isCall(ref.type) || (!!made && !made.drawn);
	});

function stateOf(status: EmbedData['status']): StepState {
	if (status === 'processing') return 'running';
	return status === 'finished' ? 'done' : 'failed';
}

/** A page, map or chart, also while it is still being written; see `embedLook.ts`. */
async function isPage(embed: EmbedData): Promise<boolean> {
	const opened = await openEmbed(embed.embed_id, async () => ({ ...embed, status: 'finished' }));
	return !!opened && VISUAL_KINDS.includes(opened.kind);
}

/**
 * The steps in the order the answer names them; one that is not on this device yet is left out. The
 * last page, map or chart it made stands above it as its picture: that is no step.
 */
export async function stepsOf(message: ThreadMessage, nameOf: (app: string) => string): Promise<Steps> {
	const rows: StepRow[] = [];
	let known = true;
	let picture: string | undefined;
	const seen = new Set<string>();
	for (const ref of extractEmbedReferences(message.content)) {
		if (seen.has(ref.embed_id)) continue;
		seen.add(ref.embed_id);
		const embed = await resolveEmbed(ref.embed_id);
		if (!embed) {
			known = false;
			continue;
		}
		const content = (await decodeToonContent(embed.content)) ?? {};
		const state = stateOf(embed.status);
		const row = { id: ref.embed_id, type: embed.type, state, content, opens: state === 'done' && opens(embed.type, content) };
		if (isCall(ref.type) || isCall(embed.type)) {
			const [app, skill] = [text(content, 'app_id'), text(content, 'skill_id')];
			if (app) rows.push({ ...row, app, skill, sentence: stepSentence({ app, skill, state, content, appName: nameOf(app) }) });
			continue;
		}
		const made = madeOf(embed.type);
		if (!made) continue;
		if (made.drawn && state !== 'failed' && (await isPage(embed))) picture = ref.embed_id;
		rows.push({ ...row, app: made.app, skill: '', sentence: madeSentence(made.kind, state) });
	}
	return { rows: rows.filter((row) => row.id !== picture), known };
}

/** A read right after a reload is refused while the sign-in settles, and nothing says when it would succeed. */
const READ_AGAIN_MS = [500, 1_500, 4_000, 11_000, 20_000];

/** Tells the steps of an answer, and again while something it names could not be read yet. The result ends the reading. */
export function followSteps(message: ThreadMessage, nameOf: (app: string) => string, onSteps: (steps: Steps) => void): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let current = true;
	const read = async (again: number): Promise<void> => {
		const steps = await stepsOf(message, nameOf);
		if (!current) return;
		onSteps(steps);
		if (!steps.known && again < READ_AGAIN_MS.length) timer = setTimeout(() => start(again + 1), READ_AGAIN_MS[again]);
	};
	const start = (again: number): void => {
		read(again).catch((error: unknown) => console.error('[timeline/chat] reading the steps failed', error));
	};
	start(0);
	return () => {
		current = false;
		clearTimeout(timer);
	};
}

/** Photos stand four in a row, videos two, anything else alone with its name beside it. */
const ROOM: Record<string, number> = { images: 4, videos: 2 };

export async function findsOf(row: StepRow, chatId: string, signal: AbortSignal, locale?: string): Promise<StepFinds> {
	const room = ROOM[row.app] ?? 1;
	const shown: StepFound[] = [];
	if (row.state !== 'done' || !row.skill) return { shown, more: 0 };
	const ids = childIds(row.content);
	const inside = ids.length === 0 ? records(row.content.results) : [];
	for (const id of ids) {
		if (shown.length >= room || signal.aborted) break;
		const found = await readFound(row, id, chatId, signal, locale);
		if (found) shown.push(found);
	}
	for (const content of inside) {
		if (shown.length >= room) break;
		const found = foundOf(row.app, row.skill, content, locale);
		if (found) shown.push(found);
	}
	const all = keptResults(row.content) ?? shown.length;
	return { shown, more: shown.length > 0 ? Math.max(0, all - shown.length) : 0 };
}
