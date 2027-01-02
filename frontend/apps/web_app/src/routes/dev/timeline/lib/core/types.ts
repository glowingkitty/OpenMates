/**
 * Shared data model of the timeline interface (/dev/timeline).
 *
 * One TimelineCard per thing on the timeline. Cards are put together ON THE DEVICE from
 * decrypted chats, workflow runs, appointments and suggestions; the server never gets the
 * list in readable form. Real data only: a field without a real source stays undefined and
 * the UI leaves that part out. Never fill gaps with invented content.
 */

import type { InfoPicture } from '../pictures/info/types';

/** Where a card stands on the timeline (prototype `s`: done / now / ask / next / you). */
export type CardState = 'done' | 'running' | 'needs_you' | 'next' | 'for_you';

/** What a card is made from. */
export type CardSource =
	| 'chat'
	| 'workflow_run'
	| 'appointment'
	| 'reminder'
	| 'task'
	| 'suggestion';

/** Kinds of results. Pens (drawing) are offered only on VISUAL_KINDS. */
export type ResultKind = 'image' | 'video' | 'web_page' | 'chart' | 'map' | 'list' | 'text' | 'app';
export const VISUAL_KINDS: readonly ResultKind[] = ['image', 'video', 'web_page', 'chart', 'map'];

/** How drawn content is laid out; chosen by the kind of content, so neighbours differ. */
export type DrawnLayout =
	| 'list'
	| 'steps'
	| 'table'
	| 'number'
	| 'quote'
	| 'code'
	| 'text'
	/** The beginning of an answer (`heading`) as a message of OpenMates, for a card without a picture. */
	| 'answer'
	| 'question'
	| 'results'
	| 'route'
	| 'events'
	| 'recipe'
	| 'mail'
	| 'document'
	| 'app';

/**
 * Real content of a chat, drawn large like a cropped document (prototype: `tax`, `lease`,
 * `trains`, `words`, `chart`). Every text comes from the decrypted chat, nothing is invented.
 * At card size two to four short lines are readable; the rest is cropped, never shrunk.
 */
export interface DrawnPicture {
	/** The picture of a template (pictures/info), drawn instead of all below. */
	info?: InfoPicture;
	layout: DrawnLayout;
	/** The real heading or key sentence, set large. */
	heading?: string;
	/** Points, steps, results or table rows, already shortened; at most six are drawn. */
	rows?: { cells: string[]; strong?: boolean; done?: boolean }[];
	/** How many rows (without the column names) or steps there really are, when `rows` holds fewer. */
	total?: number;
	/** `number`: the figure set very large, with `heading` as what it means. */
	figure?: string;
	/** `code`: the first real lines. */
	code?: string;
	/** The points stand in full or not at all, and no title stands above them. */
	titled?: boolean;
	/** Seed for the calm tint: project id, else category, else chat id. */
	tint: string;
}

/** Pointer to the picture of a card: the newest visual embed of the chat, never a copy of it. */
export interface CardPicture {
	kind: ResultKind;
	/** Embed the picture comes from; resolved and decrypted through the existing embed store. */
	embedId?: string;
	/** Ready-to-use object/blob/data URL once resolved on this device. */
	url?: string;
	/** Content of the chat drawn as a picture, when there is no real visual. */
	drawn?: DrawnPicture;
	/** Several pictures side by side (prototype: bakery variants A/B/C). */
	variants?: { label: string; embedId?: string; url?: string }[];
}

/** An answer that is itself a website, picture, document or app: its embed in the chat. */
export interface CardResult {
	kind: ResultKind;
	embedId: string;
}

/** One choice of a question. `action` choices act directly instead of being sent as text. */
export interface QuestionChoice {
	id: string;
	label: string;
	action?: 'camera' | 'file' | 'answer';
}

/** "Needs your input": what is missing, why it matters, and the choices. */
export interface CardQuestion {
	heading: string;
	text: string;
	choices: QuestionChoice[];
	/** More than one choice may be picked (prototype `m`). */
	multiple?: boolean;
}

/** One point of "done means"; ticked only after it was really checked. */
export interface DonePoint {
	text: string;
	checked: boolean;
}

/**
 * Card details stored per chat, client-encrypted with the chat key next to the title and
 * summary (`encrypted_card_meta`). This is the decrypted shape. Version it; unknown versions
 * are ignored, not guessed.
 */
export interface CardMeta {
	v: 1;
	/** When these details were written, in ms; on a merge the newer one wins. */
	updatedAt: number;
	/** What is happening right now, one short line. */
	line?: string;
	doneMeans?: DonePoint[];
	question?: CardQuestion;
	picture?: { kind: ResultKind; embedId: string };
	/** Set only when the newest answer is itself a thing to open; a picture alone is not a result. */
	result?: CardResult;
	/** Steps finished / total; a progress bar is shown only when both exist. */
	progress?: { done: number; total: number };
}

export interface ProjectRef {
	id: string;
	name: string;
	/** Existing project icon data (icon name/category) as the projects service returns it. */
	icon?: string;
	category?: string;
}

export interface TimelineCard {
	/** Stable id; also the view-transition identity `c-<id>`. For chats: the chat id. */
	id: string;
	source: CardSource;
	state: CardState;
	title: string;
	project?: ProjectRef;
	/** Chat behind the card, when there is one. */
	chatId?: string;
	/** The chat exists only in this browser tab: its words go nowhere but into its own chat. */
	incognito?: true;
	/** Sorting time in ms: finished / last activity for past and running, start time for next. */
	time: number;
	line?: string;
	/** `line` is what the server said instead of an answer to the newest question. */
	refused?: boolean;
	picture?: CardPicture;
	/** The newest answer when it is itself a thing to open; decides what a tap shows (`screenOf`). */
	result?: CardResult;
	progress?: { done: number; total: number };
	question?: CardQuestion;
	doneMeans?: DonePoint[];
	/** Next: display time ("18:30") and where it comes from ("From your calendar"). */
	when?: string;
	origin?: string;
	/** Next, For you: id of the workflow, task, reminder, appointment or suggestion behind the card. */
	sourceId?: string;
	/** For you: prepared (work already done) or idea (only asks). */
	forYouKind?: 'prepared' | 'idea';
	unread?: number;
}

/** Sections of the timeline, top to bottom. */
export interface TimelineSections {
	/** Past days, oldest first; each with its done cards. */
	past: { dayKey: string; label: string; cards: TimelineCard[] }[];
	/** Running cards above Now, shown in pairs. */
	running: TimelineCard[];
	/** Exactly one large card, or none when nothing runs and nothing waits. */
	now?: TimelineCard;
	next: TimelineCard[];
	forYou: TimelineCard[];
	/** A new account: the questions to start with stand under For you (first/starters.svelte.ts). */
	starters?: boolean;
}

/**
 * The large card under Now: what the user has just started (for that moment), else the newest
 * card that needs input, else the newest started one. Mirrors the prototype's `nowOf`.
 */
export function pickNow(live: TimelineCard[], freshId?: string): TimelineCard | undefined {
	if (live.length === 0) return undefined;
	const fresh = freshId ? live.find((c) => c.id === freshId) : undefined;
	if (fresh) return fresh;
	const byTime = [...live].sort((a, b) => a.time - b.time);
	const asking = [...byTime].reverse().find((c) => c.state === 'needs_you');
	return asking ?? byTime[byTime.length - 1];
}
