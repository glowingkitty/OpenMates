/**
 * Navigation and screen state of the timeline interface, one shared object for all areas
 * (the prototype's global `S`, typed). Areas read it and change it only through `go()`,
 * `back()` and the small setters here, so shared elements glide (View Transitions, .55 s)
 * and "back" always returns to where the user came from.
 */

import { tick } from 'svelte';

export type View =
	| 'timeline'
	| 'months'
	| 'projects'
	| 'project'
	| 'folder'
	| 'tasks'
	| 'task'
	| 'workflows'
	| 'workflow'
	| 'settings';

/** An opened full-screen thing: a card (result or its chat) or a morning/evening summary. */
export type Open =
	| { kind: 'card'; id: string; mode: 'result' | 'chat' }
	| { kind: 'summary'; which: 'morning' | 'evening'; mode: 'result' | 'chat' }
	| null;

/**
 * `awake`: inside quiet hours after "Look anyway". The plain timeline shows,
 * without greeting, day summary or the quiet hours section, until quiet hours end.
 */
export type DayPart = 'day' | 'morning' | 'evening' | 'night' | 'awake';

export interface NavState {
	view: View;
	/** Project filter of the timeline; null = All projects. */
	project: string | null;
	/** Detail ids for the views that need one. */
	projectId: string | null;
	folderId: string | null;
	taskId: string | null;
	workflowId: string | null;
	workflowTab: 'steps' | 'runs';
	open: Open;
	/** Conversation drawer pulled up. */
	drawer: boolean;
	/** Text field open instead of the three buttons. */
	typing: boolean;
	/** A call is running (the call bar replaces the three buttons). */
	inCall: boolean;
	/** Drawing on the opened result; the result is frozen while a colour is picked. */
	pen: string | null;
	/** Card held or pinched for the halfway view (covers everything); set on a 420 ms press, cleared on release. */
	hold: string | null;
	/** Card the user has just started: large under Now for that moment. */
	freshCardId: string | null;
	device: 'phone' | 'laptop';
	dark: boolean;
	dayPart: DayPart;
}

export const nav = $state<NavState>({
	view: 'timeline',
	project: null,
	projectId: null,
	folderId: null,
	taskId: null,
	workflowId: null,
	workflowTab: 'steps',
	open: null,
	drawer: false,
	typing: false,
	inCall: false,
	pen: null,
	hold: null,
	freshCardId: null,
	device: 'phone',
	dark: false,
	dayPart: 'day'
});

export type Place = Pick<
	NavState,
	'view' | 'project' | 'projectId' | 'folderId' | 'taskId' | 'workflowId' | 'workflowTab' | 'open'
>;

const history: Place[] = [];
/** Counts history changes, so a label that names the back target follows them. */
const historyChanges = $state({ count: 0 });

function place(): Place {
	return {
		view: nav.view,
		project: nav.project,
		projectId: nav.projectId,
		folderId: nav.folderId,
		taskId: nav.taskId,
		workflowId: nav.workflowId,
		workflowTab: nav.workflowTab,
		open: nav.open ? { ...nav.open } : null
	};
}

function reducedMotion(): boolean {
	return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * The one card whose picture glides in the running transition. Only this card carries a
 * transition name: a name must be unique on the page, and a named neighbour would be painted
 * above the opening screen.
 */
const gliding = $state<{ card: string | null }>({ card: null });

/** Where a card's picture is shown: in a list of a page, in a summary, on the opened card. */
type Layer = 'list' | 'summary' | 'open';

/**
 * Transition name for the picture of a card, or undefined while that card does not glide or a layer
 * above shows it, so the name exists once. Put it, with the class `tl-glide`, on a box that stays
 * in the page while its content loads: the browser drops the animation when a named element is removed.
 */
export function cardName(id: string, layer: Layer = 'list'): string | undefined {
	if (gliding.card !== id) return undefined;
	const top: Layer = !nav.open || opening.ahead ? 'list' : nav.open.kind === 'card' ? 'open' : 'summary';
	return layer === top ? `c-${id}` : undefined;
}

/**
 * True while an opening card is laid out over the old screen without being seen (shell.css, `.ahead`),
 * until its first words stand. Waiting inside the transition instead would show the finished screen
 * for that long in Safari's engine, before the picture sets off from the old one.
 */
export const opening = $state<{ ahead: boolean }>({ ahead: false });

/** Counts transitions, so an earlier one that ends late does not take the name from a newer one. */
let glideCount = 0;
/** Ends with the running transition; null while none runs. */
let landing: Promise<void> | null = null;
/** A glide takes .55 s. An engine that never reports its end holds nobody up for longer than this. */
const LANDED_AT_LATEST_MS = 1000;

async function noneRuns(): Promise<void> {
	// A second tap replaces the running transition with a new one, which is waited for as well.
	while (landing) await landing;
}

/**
 * Resolves when nothing glides any more: at once without a transition (reduced motion, no support,
 * opened by address), else when it has ended or was skipped, and always after a fixed limit. Heavy
 * work, such as building the messages of a chat, waits for it: it would stop the picture on its way.
 */
export async function landed(): Promise<void> {
	let limit: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<void>((resolve) => (limit = setTimeout(resolve, LANDED_AT_LATEST_MS)));
	await Promise.race([noneRuns(), late]);
	clearTimeout(limit);
}

/** The glide starts this long after the tap at the latest, whether or not the opening screen is complete. */
const GLIDE_AT_LATEST_MS = 150;
/** True while a card's screen is built ahead of its glide. */
let building = false;
let held: { until: Promise<void>; late: () => void } | null = null;

/**
 * A screen that is being opened asks the glide to wait until its first words stand, so that they
 * are part of the new picture. Returns false when no glide is about to start. `late` is called when
 * the time is over first: the glide then starts without them. While it waits the old screen stays.
 */
export function holdGlide(until: Promise<void>, late: () => void): boolean {
	if (!building) return false;
	held = { until, late };
	return true;
}

async function waitForHeld(tapped: number): Promise<void> {
	const asked = held;
	held = null;
	if (!asked) return;
	let limit: ReturnType<typeof setTimeout> | undefined;
	const over = new Promise<'late'>((resolve) => {
		limit = setTimeout(() => resolve('late'), Math.max(0, tapped + GLIDE_AT_LATEST_MS - performance.now()));
	});
	const first = await Promise.race([asked.until, over]);
	clearTimeout(limit);
	if (first !== 'late') return;
	asked.late();
	await tick();
}

/** True while a change is applied: a change inside a change belongs to the same transition. */
let applying = false;

function apply(change: () => void): void {
	applying = true;
	try {
		change();
	} finally {
		applying = false;
	}
}

/**
 * The one path for every change of view: runs it inside a View Transition when the browser has
 * them and motion is allowed. `card` names the card whose picture moves from one screen to the other.
 */
export function glide(change: () => void, card: string | null = null, ahead = false): void {
	if (applying) {
		change();
		return;
	}
	const doc = typeof document === 'undefined' ? undefined : document;
	if (!doc || typeof doc.startViewTransition !== 'function' || reducedMotion()) {
		apply(change);
		return;
	}
	const turn = ++glideCount;
	const tapped = performance.now();
	// Set before the start: the browser takes the old picture at the next frame, after Svelte has drawn the name.
	gliding.card = card;
	// What an earlier tap was still preparing is simply there.
	opening.ahead = false;
	const end = ahead
		? buildAhead(change, tapped).then(() => (turn === glideCount ? run(doc, () => (opening.ahead = false)) : undefined))
		: run(doc, change);
	const mine = end.finally(() => {
		if (landing === mine) landing = null;
		if (turn === glideCount) gliding.card = null;
	});
	landing = mine;
}

/** Builds the opening screen unseen, and waits a moment when it asks for that. */
async function buildAhead(change: () => void, tapped: number): Promise<void> {
	building = true;
	try {
		opening.ahead = true;
		apply(change);
		await tick();
	} catch (error) {
		opening.ahead = false;
		console.error('[timeline] a change of view failed', error);
	} finally {
		building = false;
	}
	await waitForHeld(tapped);
}

/** The transition itself; resolves when it has ended or was skipped. */
function run(doc: Document, change: () => void): Promise<void> {
	const transition = doc.startViewTransition(async () => {
		apply(change);
		// The new picture is taken when this ends, so Svelte must have drawn the new screen.
		await tick();
	});
	// A transition the browser gives up on (two elements with one name, a hidden
	// tab) still applies the change; it only skips the animation. Say so once.
	// A skipped transition rejects `ready`; `finished` still resolves once the
	// change is applied, and rejects only when the change itself throws.
	transition.updateCallbackDone.catch((error: unknown) => console.error('[timeline] a change of view failed', error));
	transition.ready.catch((reason: unknown) => reportSkippedGlide(reason));
	return transition.finished.catch((reason: unknown) => reportSkippedGlide(reason));
}

let skippedGlideReported = false;
function reportSkippedGlide(reason: unknown): void {
	if (skippedGlideReported) return;
	skippedGlideReported = true;
	console.warn('[timeline] a view transition was skipped; the change was applied without animation', reason);
}

const cardOf = (open: Open | undefined): string | null => (open?.kind === 'card' ? open.id : null);

let cardOpens: ((id: string) => void) | null = null;

/**
 * `run` is called at the tap that opens a card, before anything is drawn, when no card or summary
 * is open yet. What the card needs can be read while its screen is being built. Returns the end.
 */
export function beforeCardOpens(run: (id: string) => void): () => void {
	cardOpens = run;
	return () => {
		if (cardOpens === run) cardOpens = null;
	};
}

/**
 * Moves to another place; the current one is remembered for `back()`. `also` changes state outside
 * `nav` (a menu that closes) in the same transition.
 */
export function go(patch: Partial<Place>, opts: { remember?: boolean; also?: () => void } = {}): void {
	if (opts.remember !== false) {
		history.push(place());
		historyChanges.count += 1;
	}
	const opens = patch.open?.kind === 'card' && !nav.open ? patch.open.id : null;
	if (opens) cardOpens?.(opens);
	glide(
		() => {
			Object.assign(nav, patch);
			opts.also?.();
		},
		cardOf(patch.open) ?? cardOf(nav.open),
		// Only the card is new: anything else that changes would be seen at once.
		!!opens && Object.keys(patch).length === 1
	);
}

/** Returns to where the user came from; without history it closes what is open, then the timeline. */
export function back(): void {
	const previous = history.pop();
	if (previous) historyChanges.count += 1;
	glide(
		() => {
			if (previous) Object.assign(nav, previous);
			else if (nav.open) nav.open = null;
			else nav.view = 'timeline';
		},
		cardOf(nav.open) ?? cardOf(previous?.open)
	);
}

/**
 * Leaves cards that no longer exist, such as a deleted chat. No remembered place leads to them any
 * more, so "back" from its conversation does not end on its result.
 */
export function leaveCards(gone: readonly string[]): void {
	const isGone = (open: Open): boolean => open?.kind === 'card' && gone.includes(open.id);
	const kept = history.filter((p) => !isGone(p.open));
	if (kept.length !== history.length) {
		history.splice(0, history.length, ...kept);
		historyChanges.count += 1;
	}
	if (isGone(nav.open)) back();
}

export const openCard = (id: string, mode: 'result' | 'chat' = 'result'): void =>
	go({ open: { kind: 'card', id, mode } });

export const openChatOf = (id: string): void => go({ open: { kind: 'card', id, mode: 'chat' } });

/** For tests and deep links: the history length, so a spec can assert "back returns here". */
export const historyLength = (): number => history.length;

/**
 * The place `back()` returns to, for a label on the back button. Null when there
 * is no history: back then closes what is open, or shows the timeline.
 */
export function backPlace(): Readonly<Place> | null {
	void historyChanges.count;
	return history.at(-1) ?? null;
}
