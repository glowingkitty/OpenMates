/**
 * The one way the timeline interface asks for what is inside projects: the chat-to-project index of
 * the timeline and the Projects views share it, so opening either does not flood the server.
 *
 * All reads go through one queue (projects/calmReads.ts), full contents first: a view waits for
 * them. A project is read again only when the project list reports something new about it (time, version or number of items), when this app
 * says it changed it, or after ten minutes. The chats of a project come from its full contents if
 * those are here already, else from the smaller chats-only read of the server.
 *
 * Decrypted contents stay in memory only, in the app's own cache, which empties itself when the
 * account, the team or the keys change.
 */
import { getProjectContents, type ProjectViewModel } from '@openmates/ui/src/services/projectService';
import { PROJECTS_CHANGED_EVENT } from '@openmates/ui/src/services/projectBrowserEvents';
import { WorkspaceQueryCache } from '@openmates/ui/src/services/workspaceQueryCache';
import { calmly } from '../projects/calmReads';

type Contents = Awaited<ReturnType<typeof getProjectContents>>;
type Kind = 'all' | 'chats';

const cache = new WorkspaceQueryCache<{ mark: string; contents: Contents }>({ ttlMs: 600_000, maxEntries: 1000 });

/** Counts local changes per project ('' = a change without a named project). */
const changes = new Map<string, number>();
if (typeof window !== 'undefined') {
	window.addEventListener(PROJECTS_CHANGED_EVENT, (event) => {
		const id = (event as CustomEvent<{ projectId?: string } | undefined>).detail?.projectId ?? '';
		changes.set(id, (changes.get(id) ?? 0) + 1);
	});
}

function markOf(project: ProjectViewModel): string {
	const { updated_at, version, item_count } = project.encrypted;
	return [updated_at, version, item_count, changes.get(project.project_id) ?? 0, changes.get('') ?? 0].join('|');
}

const keyOf = (project: ProjectViewModel, kind: Kind): string => `${project.teamId ?? ''}|${project.project_id}|${kind}`;

function known(project: ProjectViewModel, kind: Kind): Contents | undefined {
	const key = keyOf(project, kind);
	const entry = cache.isFresh(key) ? cache.peek(key) : undefined;
	return entry?.mark === markOf(project) ? entry.contents : undefined;
}

async function read(project: ProjectViewModel, kind: Kind): Promise<Contents> {
	const load = async () => {
		const job = async () => {
			// Taken when the read starts: a change during the wait is in the answer, one after it is not.
			const mark = markOf(project);
			return { mark, contents: await getProjectContents(project, { teamId: project.teamId }, kind === 'chats') };
		};
		return calmly(job, kind === 'all');
	};
	return (await cache.load(keyOf(project, kind), load, { force: true })).contents;
}

/** Folders and items of a project; the same object as before while nothing changed. */
export async function contentsOfProject(project: ProjectViewModel): Promise<Contents> {
	return known(project, 'all') ?? (await read(project, 'all'));
}

/** Ids of the chats in a project. A project without items is not asked for. */
export async function chatIdsOfProject(project: ProjectViewModel): Promise<string[]> {
	if (project.encrypted.item_count === 0) return [];
	const contents = known(project, 'all') ?? known(project, 'chats') ?? (await read(project, 'chats'));
	return contents.items.filter((item) => item.item_type === 'chat').map((item) => item.target_id);
}
