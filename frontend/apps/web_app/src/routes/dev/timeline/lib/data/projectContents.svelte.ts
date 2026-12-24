/**
 * Projects, their folders, files, chats and "Good to know" for the timeline interface
 * (area E: ProjectsView, ProjectView, FolderView).
 *
 * Real data only, through the existing Projects services: the project list and key come from
 * `listProjects`, contents (folders, embeds, uploads, chats) from projectReads.ts, decrypted on
 * this device. "Good to know" lists the titles of the project's stored memory and
 * rule documents (`.openmates/memories|rules/*.md`, read with `readEncryptedProjectFile` and the
 * existing `parseRuleDocument`); without such documents the block is left out. Nothing is
 * invented: a project without visual results shows its icon, an empty folder says so.
 */
import { untrack } from 'svelte';
import {
	listProjects,
	readEncryptedProjectFile,
	subscribeProjects,
	type ProjectFolderViewModel,
	type ProjectItemViewModel,
	type ProjectViewModel
} from '@openmates/ui/src/services/projectService';
import {
	projectBrowserItemName,
	projectVirtualBrowserView
} from '@openmates/ui/src/services/projectBrowserTree';
import { parseRuleDocument } from '@openmates/ui/src/utils/ruleDocuments';
import { projectReadmeText } from '@openmates/ui/src/services/projectReadme';
import { computeSHA256 } from '@openmates/ui/src/message_parsing/utils';
import { calmly } from '../projects/calmReads';
import { contentsOfProject } from './projectReads';

export interface ProjectContents {
	folders: ProjectFolderViewModel[];
	items: ProjectItemViewModel[];
	/** folder_id -> hashed folder id, as items reference their folder by hash. */
	folderHashes: Map<string, string>;
}

type Load<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'error'; message: string };

export const projectsData = $state<{
	ready: boolean;
	items: ProjectViewModel[];
	error: string | null;
	contents: Record<string, Load<ProjectContents>>;
	goodToKnow: Record<string, Load<string[]>>;
}>({ ready: false, items: [], error: null, contents: {}, goodToKnow: {} });

const RULE_PATH = /^\.openmates\/(?:memories|rules)\/[a-zA-Z0-9_-]+\.md$/;
const HIDDEN_PREFIX = '.openmates/';

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

let started = 0;
let unsubscribe: (() => void) | null = null;

/** Loads the project list and keeps it current; returns the stop function for onMount. */
export function startProjects(): () => void {
	started += 1;
	if (started === 1) {
		void refreshProjects();
		unsubscribe = subscribeProjects(() => void refreshProjects());
	}
	return () => {
		started -= 1;
		if (started === 0) {
			unsubscribe?.();
			unsubscribe = null;
		}
	};
}

async function refreshProjects(): Promise<void> {
	try {
		const list = await listProjects();
		projectsData.items = [...list].sort(
			(a, b) => (b.encrypted.updated_at ?? 0) - (a.encrypted.updated_at ?? 0)
		);
		projectsData.error = null;
		// Contents already on screen follow; only projects that changed are read again.
		for (const project of list) if (projectsData.contents[project.project_id]) void loadContents(project);
	} catch (error) {
		console.error('[timeline/projects] Project list failed:', error);
		projectsData.error = `Projects could not be loaded: ${message(error)}`;
	} finally {
		projectsData.ready = true;
	}
}

export function projectById(id: string | null): ProjectViewModel | undefined {
	return id ? projectsData.items.find((p) => p.project_id === id) : undefined;
}

const inFlight = new Map<string, Promise<void>>();
/** After a failure the server gets this long before the same project is asked for again. */
const PAUSE_MS = 30_000;
const failedAt = new Map<string, number>();
/** What stands in `projectsData.contents` now, to leave it alone while nothing changed. */
const shown = new Map<string, object>();

/**
 * Loads (or refreshes) the decrypted contents of one project into `projectsData.contents`.
 * Untracked: it is called from effects, and an effect that followed the state written here would
 * ask the server again after every failure, without end.
 */
export function loadContents(project: ProjectViewModel): Promise<void> {
	return untrack(() => startLoading(project));
}

function startLoading(project: ProjectViewModel): Promise<void> {
	const id = project.project_id;
	const running = inFlight.get(id);
	if (running) return running;
	if (Date.now() - (failedAt.get(id) ?? -Infinity) < PAUSE_MS) return Promise.resolve();
	if (!projectsData.contents[id]) projectsData.contents[id] = { status: 'loading' };
	const job = (async () => {
		try {
			const contents = await contentsOfProject(project);
			if (shown.get(id) === contents) return;
			const { folders, items } = contents;
			const pairs = await Promise.all(
				folders.map(async (f) => [f.folder_id, await computeSHA256(f.folder_id)] as const)
			);
			projectsData.contents[id] = {
				status: 'ready',
				value: { folders, items, folderHashes: new Map(pairs) }
			};
			shown.set(id, contents);
			failedAt.delete(id);
		} catch (error) {
			console.error('[timeline/projects] Contents failed for a project:', error);
			projectsData.contents[id] = { status: 'error', message: `Files could not be loaded: ${message(error)}` };
			shown.delete(id);
			failedAt.set(id, Date.now());
		} finally {
			inFlight.delete(id);
		}
	})();
	inFlight.set(id, job);
	return job;
}

export function contentsOf(id: string | null): ProjectContents | undefined {
	const entry = id ? projectsData.contents[id] : undefined;
	return entry?.status === 'ready' ? entry.value : undefined;
}

function pathOf(item: ProjectItemViewModel): string {
	return typeof item.metadata.path === 'string' ? item.metadata.path : '';
}

const time = (item: ProjectItemViewModel) => item.encrypted.updated_at || item.encrypted.created_at || 0;

/** Files are embeds and uploads, never chats or workflows; internal memory files stay out. */
export function isFile(item: ProjectItemViewModel): boolean {
	return (
		(item.item_type === 'embed' || item.item_type === 'upload') &&
		!pathOf(item).startsWith(HIDDEN_PREFIX)
	);
}

export const fileName = (item: ProjectItemViewModel): string => projectBrowserItemName(item);

/** Newest files first. */
export function latestFiles(contents: ProjectContents, limit = 8): ProjectItemViewModel[] {
	return contents.items.filter(isFile).sort((a, b) => time(b) - time(a)).slice(0, limit);
}

/** Chat ids of the project, newest first. */
export function projectChats(contents: ProjectContents): ProjectItemViewModel[] {
	return contents.items.filter((i) => i.item_type === 'chat').sort((a, b) => time(b) - time(a));
}

/**
 * A folder of the "All files" / folder views. Real folders are keyed `f:<folder_id>`;
 * folders that only exist as paths of hosted project files are keyed `v:<path>`.
 */
export interface FolderEntry {
	key: string;
	name: string;
	/** Files directly inside, newest first (pictures of the tile). */
	files: ProjectItemViewModel[];
	/** Number of files and folders directly inside. */
	count: number;
}

function realFolderEntry(c: ProjectContents, folder: ProjectFolderViewModel): FolderEntry {
	const hash = c.folderHashes.get(folder.folder_id);
	const files = c.items
		.filter((i) => isFile(i) && hash && i.encrypted.hashed_folder_id === hash)
		.sort((a, b) => time(b) - time(a));
	const sub = c.folders.filter((f) => hash && f.parentHash === hash).length;
	return { key: `f:${folder.folder_id}`, name: folder.name || 'Untitled folder', files, count: files.length + sub };
}

function virtualEntries(c: ProjectContents, path: string | null): {
	folders: FolderEntry[];
	files: ProjectItemViewModel[];
} {
	const view = projectVirtualBrowserView(c.items, path);
	const folders = view.folders
		.filter((f) => !`${f.path}/`.startsWith(HIDDEN_PREFIX))
		.map((f) => {
			const inner = projectVirtualBrowserView(c.items, f.path);
			const files = inner.items.filter(isFile).sort((a, b) => time(b) - time(a));
			return { key: `v:${f.path}`, name: f.name, files, count: f.children?.length ?? files.length };
		});
	return { folders, files: view.items.filter(isFile).sort((a, b) => time(b) - time(a)) };
}

/** What a folder key (or the root, null) holds: sub-folders first, then its files. */
export function folderView(
	c: ProjectContents,
	key: string | null
): { name: string | null; folders: FolderEntry[]; files: ProjectItemViewModel[] } {
	if (key === null) {
		const real = c.folders.filter((f) => !f.parentHash).map((f) => realFolderEntry(c, f));
		const virtual = virtualEntries(c, null);
		return { name: null, folders: [...real, ...virtual.folders], files: virtual.files };
	}
	if (key.startsWith('v:')) {
		const path = key.slice(2);
		const virtual = virtualEntries(c, path);
		return { name: path.split('/').at(-1) ?? path, ...virtual };
	}
	const folder = c.folders.find((f) => `f:${f.folder_id}` === key);
	if (!folder) return { name: null, folders: [], files: [] };
	const hash = c.folderHashes.get(folder.folder_id);
	const folders = c.folders.filter((f) => hash && f.parentHash === hash).map((f) => realFolderEntry(c, f));
	return { name: folder.name || 'Untitled folder', folders, files: realFolderEntry(c, folder).files };
}

/** Titles of the project's stored memory / rule documents ("Good to know"). */
export async function loadGoodToKnow(project: ProjectViewModel, contents: ProjectContents): Promise<void> {
	const id = project.project_id;
	if (projectsData.goodToKnow[id]) return;
	const docs = contents.items.filter((i) => RULE_PATH.test(pathOf(i)));
	if (docs.length === 0) {
		projectsData.goodToKnow[id] = { status: 'ready', value: [] };
		return;
	}
	projectsData.goodToKnow[id] = { status: 'loading' };
	try {
		const titles = await Promise.all(
			docs.slice(0, 12).map(async (doc) => {
				const head = await calmly(() => readEncryptedProjectFile(project, doc.target_id, { teamId: project.teamId }));
				const text = projectReadmeText(head.content);
				return text === null ? null : parseRuleDocument(text).title;
			})
		);
		projectsData.goodToKnow[id] = {
			status: 'ready',
			value: titles.filter((t): t is string => Boolean(t))
		};
	} catch (error) {
		console.error('[timeline/projects] Good to know failed:', error);
		projectsData.goodToKnow[id] = { status: 'error', message: `Good to know could not be read: ${message(error)}` };
	}
}
