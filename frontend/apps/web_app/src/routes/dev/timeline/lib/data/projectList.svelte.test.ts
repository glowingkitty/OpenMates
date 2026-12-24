/** The project names must not wait for, or be lost with, the slower reads of what is in the projects. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listProjects, chatIdsOfProject } = vi.hoisted(() => ({
	listProjects: vi.fn(),
	chatIdsOfProject: vi.fn()
}));
vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects }));
vi.mock('./projectReads', () => ({ chatIdsOfProject }));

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
		await loadProjects();
		expect(names(projectList.items)).toEqual(['Garden', 'Kitchen renovation']);
		expect(projectList.error).toContain('offline');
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
		expect(projectList.error).toContain('offline');
		log.mockRestore();
	});
});
