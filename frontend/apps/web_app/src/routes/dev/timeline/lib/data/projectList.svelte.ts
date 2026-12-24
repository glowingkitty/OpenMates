/**
 * Projects of the signed-in account for the timeline interface (top strip, project filter,
 * project of each card). Real data only: names, icons and categories come decrypted from the
 * existing projects service; which chat belongs to which project comes from the existing
 * chat-to-project index (`loadChatProjectIndex`). Nothing here talks to the server directly.
 */
import { listProjects, type ProjectViewModel } from '@openmates/ui/src/services/projectService';
import { loadChatProjectIndex, invalidateChatProjectIndex } from '@openmates/ui/src/services/chatProjectService';
import type { ProjectRef } from '../core/types';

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
 * Loads projects, then the chat-to-project index. The names show as soon as they are there: the
 * index asks for the contents of every project, which takes longer and can fail on its own.
 * Failures are shown (projectList.error).
 */
export function loadProjects(force = false): Promise<void> {
	if (loading && !force) return loading;
	if (force) invalidateChatProjectIndex();
	loading = (async () => {
		try {
			// Started together; settled first, so a failure while the names load is not left unhandled.
			const indexed = Promise.allSettled([loadChatProjectIndex(force)]);
			const refs = (await listProjects({ force })).map(toRef);
			projectList.items = [...refs].sort((a, b) => a.name.localeCompare(b.name));
			projectList.ready = true;
			const [index] = await indexed;
			if (index.status === 'rejected') throw index.reason;
			const byId = new Map(refs.map((r) => [r.id, r]));
			const map = new Map<string, ProjectRef>();
			for (const sp of index.value) {
				const ref = byId.get(sp.id) ?? { id: sp.id, name: sp.name };
				for (const c of sp.chats) map.set(c.chatId, ref);
			}
			chatProject = map;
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
