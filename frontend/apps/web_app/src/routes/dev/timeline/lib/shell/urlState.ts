// figma-visual-proof: not-required (address handling, nothing visual changes)
/**
 * Deep links of /dev/timeline for tests, screenshots and sharing a state. Reflected from `nav`:
 *   ?view=<View>&project=<id>&folder=<id>&task=<id>&workflow=<id>&tab=runs&card=<id>&mode=result|chat
 * Accepted on load only (dev states the comparison spec opens, tests/timeline):
 *   project=first|<name>   card=now (the large card under Now)   summary=morning|evening
 *   menu=view   at=<heading label>   typing=1   call=1   drawer=1   pen=<colour>   tab=steps|runs
 * `call=1` only shows the call bar; it never starts a call. Other areas read their own keys
 * (folder=first, more, plus, models, listen) from `loadQuery`, the query the page was opened with.
 * plus dev-only overrides that are kept while navigating:
 *   ?theme=light|dark   ?day=day|morning|evening|night|awake
 * The URL only reflects `nav`; it never carries chat content.
 */
import { replaceState } from '$app/navigation';
import { page } from '$app/state';
import { nav, type DayPart, type View } from '../core/nav.svelte';

const VIEWS: readonly View[] = [
	'timeline',
	'months',
	'projects',
	'project',
	'folder',
	'tasks',
	'task',
	'workflows',
	'workflow',
	'settings'
];
const DAYS: readonly DayPart[] = ['day', 'morning', 'evening', 'night', 'awake'];

export interface Overrides {
	theme: 'light' | 'dark' | null;
	day: DayPart | null;
}

/** Load-only requests that need data first (resolved by the shell once it is there). */
export interface Pending {
	firstProject: boolean;
	/** `project=` as given; matched by id or name once the projects are there. */
	projectName: string | null;
	nowCard: { mode: 'result' | 'chat' } | null;
	menu: boolean;
	/** Heading label to scroll to ("Running", "Yesterday", "Next", ...). */
	at: string | null;
}

export const pending: Pending = { firstProject: false, projectName: null, nowCard: null, menu: false, at: null };

/** The query the page was opened with (the URL itself is rewritten from `nav` right after). */
export let loadQuery = new URLSearchParams();

/** Applies the query of the current URL to `nav` once at start; returns the dev overrides. */
export function readUrl(): Overrides {
	const q = new URLSearchParams(window.location.search);
	loadQuery = q;
	const view = q.get('view');
	if (view && (VIEWS as readonly string[]).includes(view)) nav.view = view as View;
	// "On its own" used to be a view; its old address opens the page in Settings.
	else if (view === 'own') {
		nav.view = 'settings';
		q.set('set', 'own');
	}
	const mode = q.get('mode') === 'chat' ? 'chat' : 'result';
	const project = q.get('project');
	if (project === 'first') pending.firstProject = true;
	else if (project) {
		pending.projectName = project;
		if (nav.view === 'timeline') nav.project = project;
		nav.projectId = project;
	}
	const folder = q.get('folder');
	if (folder && folder !== 'first') nav.folderId = folder;
	nav.taskId = q.get('task');
	nav.workflowId = q.get('workflow');
	const card = q.get('card');
	if (card === 'now') pending.nowCard = { mode };
	else if (card) nav.open = { kind: 'card', id: card, mode };
	const summary = q.get('summary');
	if (summary === 'morning' || summary === 'evening') nav.open = { kind: 'summary', which: summary, mode };
	pending.menu = q.get('menu') === 'view';
	pending.at = q.get('at');
	if (q.get('typing') === '1') nav.typing = true;
	if (q.get('call') === '1') nav.inCall = true;
	if (q.get('drawer') === '1') nav.drawer = true;
	const pen = q.get('pen');
	if (pen) nav.pen = pen;
	if (q.get('tab') === 'runs') nav.workflowTab = 'runs';
	const theme = q.get('theme');
	const day = q.get('day');
	return {
		theme: theme === 'light' || theme === 'dark' ? theme : null,
		day: day && (DAYS as readonly string[]).includes(day) ? (day as DayPart) : null
	};
}

/** What a provider adds to the address on the way back from connecting an account (`connectedAccountOAuthReturn.ts`). */
const RETURN_PARAMS = ['oauth_handoff_id', 'oauth_error', 'error', 'error_description'];

/** Writes the current place into the URL without adding history entries. */
export function writeUrl(o: Overrides): void {
	const q = new URLSearchParams();
	if (nav.view !== 'timeline') q.set('view', nav.view);
	const project = nav.view === 'timeline' ? nav.project : nav.view === 'project' || nav.view === 'folder' ? nav.projectId : null;
	if (project) q.set('project', project);
	if (nav.view === 'folder' && nav.folderId) q.set('folder', nav.folderId);
	if (nav.view === 'task' && nav.taskId) q.set('task', nav.taskId);
	if (nav.view === 'workflow') {
		if (nav.workflowId) q.set('workflow', nav.workflowId);
		if (nav.workflowTab === 'runs') q.set('tab', 'runs');
	}
	if (nav.open?.kind === 'card') {
		q.set('card', nav.open.id);
		if (nav.open.mode !== 'result') q.set('mode', nav.open.mode);
	} else if (nav.open?.kind === 'summary') {
		q.set('summary', nav.open.which);
		if (nav.open.mode !== 'result') q.set('mode', nav.open.mode);
	}
	if (o.theme) q.set('theme', o.theme);
	if (o.day) q.set('day', o.day);
	// The way back from a provider's sign-in is read and removed by the page that claims it, not here.
	const back = new URLSearchParams(window.location.search);
	for (const name of RETURN_PARAMS) if (back.has(name)) q.set(name, back.get(name) ?? '');
	const search = q.toString();
	const next = window.location.pathname + (search ? `?${search}` : '') + window.location.hash;
	if (next !== window.location.pathname + window.location.search + window.location.hash) {
		replaceState(next, page.state);
	}
}
