/** The project names must not wait for, or be lost with, the slower reads of what is in the projects. */
import { readable } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listProjects, chatIdsOfProject, readChatLinks } = vi.hoisted(() => ({
	readChatLinks: vi.fn(),
	listProjects: vi.fn(),
	chatIdsOfProject: vi.fn()
}));
vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects }));
vi.mock('./projectReads', () => ({ chatIdsOfProject }));
vi.mock('@openmates/ui/src/stores/teamStore', () => ({ activeTeamId: readable(null) }));
// Hashes are played by a prefix here; the real ones are in projectListLinks.test.ts.
vi.mock('./projectListLinks', () => ({
	readChatLinks,
	hashId: async (id: string) => `#${id}`,
	knownHash: (id: string) => `#${id}`
}));

// This runner does not compile runes; the values themselves are what is tested here.
vi.stubGlobal('$state', <T>(value: T): T => value);

const PROJECTS = [
	{ project_id: 'p-kitchen', name: 'Kitchen renovation', icon: '', category: '' },
	{ project_id: 'p-garden', name: 'Garden', icon: '', category: '' }
];
const names = (items: { name: string }[]): string[] => items.map((p) => p.name);

describe('loadProjects', () => {
	beforeEach(() => {
		vi.resetModules();
		listProjects.mockReset().mockResolvedValue(PROJECTS);
		chatIdsOfProject.mockReset();
		readChatLinks.mockReset().mockResolvedValue(null);
	});

	// contract-test: tooling
	it('takes the project of every chat from the one read and asks no project by itself', async () => {
		readChatLinks.mockResolvedValue([
			{ hashed_project_id: '#p-garden', target_id_hash: '#c-1' },
			{ hashed_project_id: '#p-unknown', target_id_hash: '#c-2' }
		]);
		const { loadProjects, projectList, projectOfChat } = await import('./projectList.svelte');
		await loadProjects();
		expect(projectOfChat('c-1')?.name).toBe('Garden');
		expect(projectOfChat('c-2')).toBeUndefined();
		expect(chatIdsOfProject).not.toHaveBeenCalled();
		expect(projectList.error).toBeNull();
	});

	// contract-test: tooling
	it('keeps a project that is shown when the one read and the project itself fail later', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		readChatLinks.mockResolvedValueOnce([
			{ hashed_project_id: '#p-garden', target_id_hash: '#c-1' },
			{ hashed_project_id: '#p-kitchen', target_id_hash: '#c-2' }
		]);
		const { loadProjects, projectOfChat } = await import('./projectList.svelte');
		await loadProjects();
		chatIdsOfProject.mockImplementation(async (project: { project_id: string }) => {
			if (project.project_id === 'p-garden') throw new Error('offline');
			return [];
		});
		await loadProjects(true);
		expect(projectOfChat('c-1')?.id).toBe('p-garden');
		expect(projectOfChat('c-2')).toBeUndefined();
		log.mockRestore();
	});

	// contract-test: tooling
	it('shows the names while the contents of the projects are still loading', async () => {
		let finish: (chatIds: string[]) => void = () => {};
		chatIdsOfProject.mockImplementation((project: { project_id: string }) =>
			project.project_id === 'p-garden' ? new Promise((resolve) => (finish = resolve)) : Promise.resolve([])
		);
		const { loadProjects, projectList, projectOfChat } = await import('./projectList.svelte');
		const loading = loadProjects();
		await vi.waitFor(() => expect(names(projectList.items)).toEqual(['Garden', 'Kitchen renovation']));
		expect(projectList.ready).toBe(true);
		expect(projectOfChat('c-1')).toBeUndefined();
		finish(['c-1']);
		await loading;
		expect(projectOfChat('c-1')?.id).toBe('p-garden');
	});

	// contract-test: tooling
	it('keeps the names and says so when the contents cannot be loaded', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		chatIdsOfProject.mockRejectedValue(new Error('offline'));
		const { loadProjects, projectList } = await import('./projectList.svelte');
		expect(await loadProjects(false, false)).toBe(false);
		expect(projectList.error).toBeNull();
		expect(await loadProjects(true)).toBe(false);
		expect(names(projectList.items)).toEqual(['Garden', 'Kitchen renovation']);
		expect(projectList.error).toBe('Projects could not be loaded.');
		log.mockRestore();
	});

	// contract-test: tooling
	it('keeps what is known about a project that fails while the others are read', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		chatIdsOfProject.mockImplementation(async (project: { project_id: string }) => [`c-${project.project_id}`]);
		const { loadProjects, projectList, projectOfChat } = await import('./projectList.svelte');
		await loadProjects();
		chatIdsOfProject.mockImplementation(async (project: { project_id: string }) => {
			if (project.project_id === 'p-garden') throw new Error('offline');
			return ['c-new'];
		});
		await loadProjects(true);
		expect(projectOfChat('c-p-garden')?.id).toBe('p-garden');
		expect(projectOfChat('c-new')?.id).toBe('p-kitchen');
		expect(projectOfChat('c-p-kitchen')).toBeUndefined();
		expect(projectList.error).toBe('Projects could not be loaded.');
		log.mockRestore();
	});
});
