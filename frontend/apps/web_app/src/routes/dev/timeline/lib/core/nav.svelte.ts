/**
 * Navigation and screen state of the timeline interface, one shared object for all areas
 * (the prototype's global `S`, typed). Areas read it and change it only through `go()`,
 * `back()` and the small setters here, so shared elements glide (View Transitions, .55 s)
 * and "back" always returns to where the user came from.
 */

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
	| 'own';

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

/** Runs a state change inside a View Transition when the browser has them and motion is allowed. */
export function glide(change: () => void): void {
	const doc = typeof document === 'undefined' ? undefined : document;
	if (!doc || typeof doc.startViewTransition !== 'function' || reducedMotion()) {
		change();
		return;
	}
	const transition = doc.startViewTransition(change);
	// A transition the browser gives up on (two elements with one name, a hidden
	// tab) still applies the change; it only skips the animation. Say so once.
	// A skipped transition rejects `ready`; `finished` still resolves once the
	// change is applied, and rejects only when the change itself throws.
	transition.ready.catch((reason: unknown) => reportSkippedGlide(reason));
	transition.finished.catch((reason: unknown) => reportSkippedGlide(reason));
}

let skippedGlideReported = false;
function reportSkippedGlide(reason: unknown): void {
	if (skippedGlideReported) return;
	skippedGlideReported = true;
	console.warn('[timeline] a view transition was skipped; the change was applied without animation', reason);
}

/** Moves to another place; the current one is remembered for `back()`. */
export function go(patch: Partial<Place>, opts: { remember?: boolean } = {}): void {
	if (opts.remember !== false) {
		history.push(place());
		historyChanges.count += 1;
	}
	glide(() => Object.assign(nav, patch));
}

/** Returns to where the user came from; without history it closes what is open, then the timeline. */
export function back(): void {
	const previous = history.pop();
	if (previous) historyChanges.count += 1;
	glide(() => {
		if (previous) Object.assign(nav, previous);
		else if (nav.open) nav.open = null;
		else nav.view = 'timeline';
	});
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
