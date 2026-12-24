/**
 * Projects of the signed-in account for the timeline interface (top strip, project filter,
 * project of each card). Real data only: names, icons and categories come decrypted from the
 * existing projects service; which chat belongs to which project comes from the contents of the
 * projects (projectReads.ts: one calm queue, unchanged projects are not read again).
 */
import { listProjects, type ProjectViewModel } from '@openmates/ui/src/services/projectService';
import type { ProjectRef } from '../core/types';
import { chatIdsOfProject } from './projectReads';

export const projectList = $state<{ ready: boolean; items: ProjectRef[]; error: string | null }>({
	ready: false,
	items: [],
	error: null
});

/** chat id -> project, rebuilt on every load. Read through `projectOfChat`. */
let chatProject = new Map<string, ProjectRef>();
/** Bumped after every load so derived card lists recompute. */
export const projectIndex = $state({ version: 0 });

export function projectOfChat(chatId: string): ProjectRef | undefined {
	return chatProject.get(chatId);
}

function toRef(p: ProjectViewModel): ProjectRef {
	return { id: p.project_id, name: p.name, icon: p.icon || undefined, category: p.category || undefined };
}

let loading: Promise<void> | null = null;

/**
 * Loads projects, then which chat belongs to which project. The names show as soon as they are
 * there: the second part asks for every project, a few each second, and can fail on its own. A
 * project that fails keeps what was known about it. Failures are shown (projectList.error).
 */
export function loadProjects(force = false): Promise<void> {
	if (loading && !force) return loading;
	loading = (async () => {
		try {
			const projects = await listProjects({ force });
			const refs = projects.map(toRef);
			projectList.items = [...refs].sort((a, b) => a.name.localeCompare(b.name));
			projectList.ready = true;
			const chats = await Promise.allSettled(projects.map(chatIdsOfProject));
			const map = new Map<string, ProjectRef>();
			refs.forEach((ref, i) => {
				const read = chats[i];
				const ids = read.status === 'fulfilled' ? read.value : [...chatProject].filter(([, p]) => p.id === ref.id).map(([id]) => id);
				ids.forEach((chatId) => map.set(chatId, ref));
			});
			chatProject = map;
			const failed = chats.find((read) => read.status === 'rejected');
			if (failed) throw failed.reason;
			projectList.error = null;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error('[timeline] loading projects failed:', error);
			projectList.error = `Projects could not be loaded: ${message}`;
		} finally {
			projectList.ready = true;
			projectIndex.version++;
			loading = null;
		}
	})();
	return loading;
}
