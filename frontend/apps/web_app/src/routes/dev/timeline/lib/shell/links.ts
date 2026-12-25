/**
 * Links inside answers, and the buttons of shared app parts, name their target the way the current
 * app does: in the address after `#`, or as a page of its settings. This says where that is here.
 * A page the timeline does not have opens in the current app.
 */
import { parseDeepLink } from '@openmates/ui/src/services/deepLinkHandler';
import { go, openChatOf } from '../core/nav.svelte';
import { openAppPage } from '../settings/appPage';
import { findPage } from '../settings/pageList';
import { PAGES } from '../settings/pages/list';
import { settingsPlace } from '../settings/place.svelte';
import { runPlace } from '../workflows/runPlace.svelte';

export type Target =
	| { kind: 'chat'; id: string }
	| { kind: 'project'; id: string }
	| { kind: 'settings'; page: string }
	| { kind: 'run'; workflowId: string; runId: string }
	| { kind: 'app'; hash: string };

/** Undefined for an address that is no link of the app: nothing happens then. */
export function targetOf(hash: string): Target | undefined {
	const project = /^#project-id=([^&]+)/.exec(hash);
	if (project) return { kind: 'project', id: new URLSearchParams(hash.slice(1)).get('project-id') ?? '' };
	if (/^#(apps|embed[-_]id=)/.test(hash)) return { kind: 'app', hash };
	const link = parseDeepLink(hash);
	if (link?.type === 'settings') return { kind: 'settings', page: String(link.data.path) };
	if (link?.type === 'apps') return { kind: 'app', hash: String(link.data.hash) };
	// The timeline shows the person's own chats; a team's chat opens where teams are.
	if (link?.type === 'chat') return link.data.teamId ? { kind: 'app', hash } : { kind: 'chat', id: String(link.data.chatId) };
	return undefined;
}

/**
 * The link a workflow puts under its message, "/workflows#workflow-id=...&workflow-tab=runs&run-id=...".
 * It names a page of the current app and not a place after `#`, so a press on it is caught as such.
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
	}
	else location.assign(`/${target.hash}`);
}
