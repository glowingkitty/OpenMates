/** The project names must not wait for, or be lost with, the slower chat-to-project index. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listProjects, loadChatProjectIndex } = vi.hoisted(() => ({
	listProjects: vi.fn(),
	loadChatProjectIndex: vi.fn()
}));
vi.mock('@openmates/ui/src/services/projectService', () => ({ listProjects }));
vi.mock('@openmates/ui/src/services/chatProjectService', () => ({
	loadChatProjectIndex,
	invalidateChatProjectIndex: vi.fn()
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
		loadChatProjectIndex.mockReset();
	});

	// contract-test: tooling
	it('shows the names while the contents of the projects are still loading', async () => {
		let finish: (index: unknown) => void = () => {};
		loadChatProjectIndex.mockReturnValue(new Promise((resolve) => (finish = resolve)));
		const { loadProjects, projectList, projectOfChat } = await import('./projectList.svelte');
		const loading = loadProjects();
		await vi.waitFor(() => expect(names(projectList.items)).toEqual(['Garden', 'Kitchen renovation']));
		expect(projectList.ready).toBe(true);
		expect(projectOfChat('c-1')).toBeUndefined();
		finish([{ id: 'p-garden', name: 'Garden', chats: [{ chatId: 'c-1' }] }]);
		await loading;
		expect(projectOfChat('c-1')?.id).toBe('p-garden');
	});

	// contract-test: tooling
	it('keeps the names and says so when the contents cannot be loaded', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		loadChatProjectIndex.mockRejectedValue(new Error('offline'));
		const { loadProjects, projectList } = await import('./projectList.svelte');
		await loadProjects();
		expect(names(projectList.items)).toEqual(['Garden', 'Kitchen renovation']);
		expect(projectList.error).toContain('offline');
		log.mockRestore();
	});
});
