// figma-visual-proof: not-required (unit test only)
// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
	return { offer: vi.fn(), disconnect: vi.fn() };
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
vi.mock('@openmates/ui/src/services/rustCore/projects/localAgentClient', () => ({ LOCAL_AGENTS_ENABLED: true, localAgentOffer: h.offer, disconnectLocalAgent: h.disconnect }));
import { agentsByComputer, agentsOn, disconnectComputer, foldersFor, loadLocalAgents, localAgents } from './localAgents.svelte';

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
		h.offer.mockRejectedValueOnce({ code: 'source_offline' }).mockResolvedValue({ computer: 'Studio laptop', agents: ['claude'] });
		await loadLocalAgents();
		expect(localAgents.choices.map(({ sourceId, agent }) => [sourceId, agent])).toEqual([['b', 'claude']]);
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat,projects.local-agents.sign-in
	it('does not offer Codex yet, and passes on only what the program says about the sign-in', async () => {
		h.offer.mockResolvedValueOnce({ computer: 'Studio laptop', agents: ['claude', 'codex'], signed_in: { claude: false } });
		h.offer.mockResolvedValueOnce({ computer: 'Studio laptop', agents: ['claude'] });
		await loadLocalAgents();
		expect(localAgents.choices.map(({ agent, signedIn }) => [agent, signedIn])).toEqual([['claude', false], ['claude', undefined]]);
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.settings
	it('disconnects every folder of the computer, and keeps what could not be ended', async () => {
		h.offer.mockResolvedValue({ computer: 'Studio laptop', agents: ['claude'] });
		await loadLocalAgents();
		h.disconnect.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
		await expect(disconnectComputer('Studio laptop')).rejects.toThrow('offline');
		expect(h.disconnect.mock.calls).toEqual([['p', 'a'], ['p', 'b']]);
		expect(localAgents.choices.map(({ sourceId }) => sourceId)).toEqual(['b']);
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.switch
	it('is off until the server has said that it is on', () => {
		expect(agentsOn({ initialized: false, disabledById: {} })).toBe(false);
		expect(agentsOn({ initialized: true, disabledById: { 'platform:local-agents': true } })).toBe(false);
		expect(agentsOn({ initialized: true, disabledById: {} })).toBe(true);
	});
});
