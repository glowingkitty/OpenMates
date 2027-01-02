// figma-visual-proof: not-required (address handling, nothing visual changes)
/**
 * Links inside answers, mails, notifications and shared pages name their target the way the old
 * app did: in the address after `#`, or as a page of its settings. This says where that is here.
 * Nothing leads back to the old app: what the timeline has no place for opens the nearest place or
 * says so in one line.
 */
import { parseDeepLink } from '@openmates/ui/src/services/deepLinkHandler';
import { pendingPairToken } from '@openmates/ui/src/stores/pairSessionStore';
import { go, openChatOf } from '../core/nav.svelte';
import { openAppPage } from '../settings/appPage';
import { findPage } from '../settings/pageList';
import { PAGES } from '../settings/pages/list';
import { settingsPlace } from '../settings/place.svelte';
import { giftCodeOf, keepGiftCode } from './giftLink';
import { runPlace } from '../workflows/runPlace.svelte';

export type Target =
	| { kind: 'chat'; id: string }
	| { kind: 'project'; id: string }
	| { kind: 'settings'; page: string }
	| { kind: 'run'; workflowId: string; runId: string }
	| { kind: 'view'; view: 'timeline' | 'projects' | 'tasks' | 'workflows' }
	| { kind: 'task'; id: string }
	| { kind: 'workflow'; id: string }
	| { kind: 'gift'; code: string }
	| { kind: 'pair'; token: string }
	/** An address that names nothing that can be opened (a gift card code that is none): said in one line. */
	| { kind: 'none' };

/** What a provider's sign-in page adds to the address on the way back (`connectedAccountOAuthReturn.ts`). */
const RETURN_PARAMS = ['oauth_handoff_id', 'oauth_error', 'error'];

const param = (hash: string, name: string): string | null => new URLSearchParams(hash.replace(/^#\/?/, '')).get(name);

/** Undefined for an address that is no link of the app: nothing happens then. */
export function targetOf(hash: string, search: string = typeof location === 'undefined' ? '' : location.search): Target | undefined {
	const plain = hash.replace(/^#\//, '#');
	const project = /^#project-id=([^&]+)/.exec(plain);
	if (project) return { kind: 'project', id: param(plain, 'project-id') ?? '' };
	if (/^#projects(&|$)/.test(plain)) return { kind: 'view', view: 'projects' };
	const task = param(plain, 'task-id');
	if (/^#task-id=/.test(plain) && task) return { kind: 'task', id: task };
	if (/^#(tasks|plans|plan-id=)/.test(plain)) return { kind: 'view', view: 'tasks' };
	const workflow = param(plain, 'workflow-id');
	if (/^#workflow-id=/.test(plain) && workflow) {
		const run = param(plain, 'run-id');
		return run ? { kind: 'run', workflowId: workflow, runId: run } : { kind: 'workflow', id: workflow };
	}
	if (/^#workflows(&|$)/.test(plain)) return { kind: 'view', view: 'workflows' };
	if (plain === '#running-chats') return { kind: 'view', view: 'timeline' };
	// What the apps workspace of the old app showed is the Apps page of Settings here.
	if (/^#apps(\/|&|$)/.test(plain)) return { kind: 'settings', page: 'apps' };
	const gift = giftCodeOf(plain);
	if (gift !== undefined) return gift ? { kind: 'gift', code: gift } : { kind: 'none' };
	// The way back from connecting an account names the app's own page in Settings: that page claims the
	// result (success or refusal) and says it. The apps list would leave the answer in the address unread.
	const back = /^#settings\/(apps\/[^&]+)/.exec(plain);
	if (back && RETURN_PARAMS.some((name) => new URLSearchParams(search).has(name))) return { kind: 'settings', page: decodeURIComponent(back[1]) };
	const link = parseDeepLink(plain);
	if (link?.type === 'settings') return { kind: 'settings', page: String(link.data.path) };
	if (link?.type === 'pair') return { kind: 'pair', token: String(link.data.token) };
	if (link?.type === 'apps') return { kind: 'settings', page: 'apps' };
	if (link?.type === 'chat') return { kind: 'chat', id: String(link.data.chatId) };
	// A result by its id without a key: its owner's chat is named by a chat address; a public event is led to its page before this.
	if (/^#embed-id=/.test(plain)) return { kind: 'none' };
	return undefined;
}

/**
 * The link a workflow puts under its message, "/workflows#workflow-id=...&workflow-tab=runs&run-id=...".
 * It names a page of the old app and not a place after `#`, so a press on it is caught as such.
 */
export function runTargetOf(href: string | null): Target | undefined {
	const [, query] = /^\/workflows#(.+)$/.exec(href ?? '') ?? [];
	const asked = new URLSearchParams(query);
	const workflowId = asked.get('workflow-id');
	return workflowId ? { kind: 'run', workflowId, runId: asked.get('run-id') ?? '' } : undefined;
}

export function openProject(projectId: string): void {
	go({ view: 'project', projectId, open: null });
}

export function openSettings(route: string): void {
	const page = findPage(PAGES, route);
	if (route && !page) return openAppPage(route);
	go({ view: 'settings', open: null }, { also: () => (settingsPlace.page = page?.id ?? '') });
}

export function follow(target: Target): void {
	if (target.kind === 'chat') openChatOf(target.id);
	else if (target.kind === 'project') openProject(target.id);
	else if (target.kind === 'settings') openSettings(target.page);
	else if (target.kind === 'run') {
		go({ view: 'workflow', workflowId: target.workflowId, workflowTab: 'runs', open: null }, { also: () => (runPlace.id = target.runId) });
	} else if (target.kind === 'view') go({ view: target.view, open: null });
	else if (target.kind === 'task') go({ view: 'task', taskId: target.id, open: null });
	else if (target.kind === 'gift') {
		keepGiftCode(`#gift-card=${target.code}`);
		openSettings('billing/gift-cards/redeem');
	} else if (target.kind === 'pair') {
		// The person still presses "allow" and passes the second check on that page; nothing is allowed here.
		pendingPairToken.set(target.token);
		// The pairing is no longer pending in this tab: the forced sign-out for a missing key applies again.
		if (sessionStorage.getItem('pendingDeepLink')?.startsWith('#pair=')) sessionStorage.removeItem('pendingDeepLink');
		openSettings('account/security/sessions/confirm-pair');
	} else if (target.kind === 'workflow') go({ view: 'workflow', workflowId: target.id, workflowTab: 'steps', open: null });
}
