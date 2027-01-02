// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
	return { offer: vi.fn() };
});
vi.mock('@openmates/ui/src/services/projectService', () => ({
	listProjects: async () => [{ project_id: 'p', name: 'Garden' }, { project_id: 't', name: 'Team', teamId: 'team' }],
	listProjectSources: async () => [
		{ source_id: 'a', sourceSessionId: 's', capabilities: ['agent'], displayName: 'garden-website' },
		{ source_id: 'b', sourceSessionId: 's', capabilities: ['agent'], displayName: 'recipes' },
		{ source_id: 'c', sourceSessionId: null, capabilities: ['agent'], displayName: 'away' },
		{ source_id: 'd', sourceSessionId: 's', capabilities: ['read'], displayName: 'files only' }
	]
}));
vi.mock('@openmates/ui/src/services/rustCore/projects/localAgentClient', () => ({ LOCAL_AGENTS_ENABLED: true, localAgentOffer: h.offer }));
import { agentsByComputer, foldersFor, loadLocalAgents, localAgents } from './localAgents.svelte';

describe('the agents offered in the model menu', () => {
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat
	it('offers only what connected own computers say is installed, once per computer', async () => {
		h.offer.mockResolvedValue({ computer: 'Studio laptop', agents: ['claude'] });
		await loadLocalAgents();
		expect(h.offer.mock.calls).toEqual([['p', 'a'], ['p', 'b']]);
		const [group, ...others] = agentsByComputer(localAgents.choices, null);
		expect(others).toEqual([]);
		expect(group.agents.map(({ agent, folder }) => [agent, folder])).toEqual([['claude', 'garden-website']]);
		expect(foldersFor(localAgents.choices, group.agents[0]).map(({ folder }) => folder)).toEqual(['garden-website', 'recipes']);
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat
	it('leaves out a computer that does not answer', async () => {
		h.offer.mockRejectedValueOnce({ code: 'source_offline' }).mockResolvedValue({ computer: 'Studio laptop', agents: ['codex'] });
		await loadLocalAgents();
		expect(localAgents.choices.map(({ sourceId, agent }) => [sourceId, agent])).toEqual([['b', 'codex']]);
	});
});
