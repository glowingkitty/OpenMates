/**
 * Projects of the signed-in account for the timeline interface (top strip, project filter,
 * project of each card). Real data only: names, icons and categories come decrypted from the
 * existing projects service. Which chat belongs to which project comes from one read for all
 * projects where the server offers it (projectListLinks.ts), else from the contents of the
 * projects (projectReads.ts: one calm queue, unchanged projects are not read again).
 */
import { get } from 'svelte/store';
import { activeTeamId } from '@openmates/ui/src/stores/teamStore';
import { listProjects, type ProjectViewModel } from '@openmates/ui/src/services/projectService';
import type { ProjectRef } from '../core/types';
import { hashId, knownHash, readChatLinks } from './projectListLinks';
import { chatIdsOfProject } from './projectReads';
import { T } from '../timeline/strings';

export const projectList = $state<{ ready: boolean; items: ProjectRef[]; error: string | null }>({
	ready: false,
	items: [],
	error: null
});

/** chat id -> project, rebuilt on every load. Read through `projectOfChat`. */
let chatProject = new Map<string, ProjectRef>();
/** Hash of a chat id -> project, from the one read for all projects. */
let linked = new Map<string, ProjectRef>();
/** Bumped after every load so derived card lists recompute. */
export const projectIndex = $state({ version: 0 });

export function projectOfChat(chatId: string): ProjectRef | undefined {
	const hash = knownHash(chatId);
	return chatProject.get(chatId) ?? (hash ? linked.get(hash) : undefined);
}

/** Puts the links into the order of the projects, as the reads project by project do. */
async function byProject(links: Awaited<ReturnType<typeof readChatLinks>>, refs: ProjectRef[]): Promise<Map<string, ProjectRef>> {
	const chats = new Map<string, string[]>();
	for (const link of links ?? []) {
		const list = chats.get(link.hashed_project_id);
		if (list) list.push(link.target_id_hash);
		else chats.set(link.hashed_project_id, [link.target_id_hash]);
	}
	const map = new Map<string, ProjectRef>();
	for (const ref of refs) for (const chat of chats.get(await hashId(ref.id)) ?? []) map.set(chat, ref);
	return map;
}

function toRef(p: ProjectViewModel): ProjectRef {
	return { id: p.project_id, name: p.name, icon: p.icon || undefined, category: p.category || undefined };
}

let loading: Promise<boolean> | null = null;
/** Counts sign-outs: a load that began before one must not bring anything back. */
let visit = 0;

/** After a sign-out: no name of a project stays in memory. */
export function forgetProjects(): void {
	visit += 1;
	loading = null;
	chatProject = new Map();
	linked = new Map();
	projectList.items = [];
	projectList.ready = false;
	projectList.error = null;
	projectIndex.version++;
}

/**
 * Loads projects, then which chat belongs to which project. The names show as soon as they are
 * there: the second part asks for every project, a few each second, and can fail on its own. A
 * project that fails keeps what was known about it. False after a failure, which is shown
 * (`projectList.error`) unless `say` is false because the caller tries again.
 */
export function loadProjects(force = false, say = true): Promise<boolean> {
	if (loading && !force) return loading;
	const during = visit;
	const mine = (async () => {
		try {
			const projects = await listProjects({ force });
			if (during !== visit) return false;
			const refs = projects.map(toRef);
			projectList.items = [...refs].sort((a, b) => a.name.localeCompare(b.name));
			projectList.ready = true;
			const team = get(activeTeamId) ?? null;
			const links = await readChatLinks(team);
			if (links && team === (get(activeTeamId) ?? null)) {
				const found = await byProject(links, refs);
				if (during !== visit) return false;
				linked = found;
				chatProject = new Map();
				projectList.error = null;
				return true;
			}
			const chats = await Promise.allSettled(projects.map(chatIdsOfProject));
			if (during !== visit) return false;
			const map = new Map<string, ProjectRef>();
			refs.forEach((ref, i) => {
				const read = chats[i];
				const ids = read.status === 'fulfilled' ? read.value : [...chatProject].filter(([, p]) => p.id === ref.id).map(([id]) => id);
				ids.forEach((chatId) => map.set(chatId, ref));
			});
			chatProject = map;
			// What the one read said stays only for projects that could not be read now.
			const unread = new Set(refs.filter((_, i) => chats[i].status === 'rejected').map((ref) => ref.id));
			linked = new Map([...linked].filter(([, ref]) => unread.has(ref.id)));
			const failed = chats.find((read) => read.status === 'rejected');
			if (failed) throw failed.reason;
			projectList.error = null;
			return true;
		} catch (error) {
			if (during !== visit) return false;
			console.error('[timeline] loading projects failed:', error);
			if (say) projectList.error = T.projectsFailed;
			return false;
		} finally {
			if (during === visit) {
				projectList.ready = true;
				projectIndex.version++;
				loading = null;
			}
		}
	})();
	loading = mine;
	return mine;
}
