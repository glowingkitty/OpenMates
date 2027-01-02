/**
 * The agent programs a person can choose in the model menu: Claude Code and Codex on their own
 * computer. Offered are only computers that are connected now and allow agents, with the programs the
 * computer itself says are installed; everywhere else the list is empty and nothing is shown. The
 * choice counts for new chats; an existing chat keeps what answers it.
 */
import { listProjects, listProjectSources } from '@openmates/ui/src/services/projectService';
import { LOCAL_AGENTS_ENABLED, localAgentOffer } from '@openmates/ui/src/services/rustCore/projects/localAgentClient';
import type { LocalAgentKind } from '@openmates/ui/src/services/rustCore/projects/localAgentProtocol';

export const AGENTS: Record<LocalAgentKind, { name: string; logo: string }> = {
	claude: { name: 'Claude Code', logo: 'icons/claude.svg' },
	codex: { name: 'Codex', logo: 'icons/openai.svg' }
};

export interface AgentChoice {
	agent: LocalAgentKind;
	projectId: string;
	sourceId: string;
	/** Name of the connected folder. */
	folder: string;
	/** Name of the computer, as the computer itself gives it. */
	computer: string;
}

export const localAgents = $state({ choices: [] as AgentChoice[], chosen: null as AgentChoice | null });

export async function loadLocalAgents(): Promise<void> {
	if (!LOCAL_AGENTS_ENABLED) return;
	const own = (await listProjects()).filter((project) => !project.teamId);
	const sources = (
		await Promise.all(
			own.map(async (project) =>
				(await listProjectSources(project))
					.filter((source) => source.sourceSessionId && source.capabilities.includes('agent'))
					.map((source) => ({ projectId: project.project_id, sourceId: source.source_id, folder: source.displayName || project.name }))
			)
		)
	).flat();
	const offers = await Promise.all(
		sources.map(async (source): Promise<AgentChoice[]> => {
			try {
				const { computer, agents } = await localAgentOffer(source.projectId, source.sourceId);
				return agents.map((agent) => ({ agent, computer, ...source }));
			} catch (error) {
				// A computer that does not answer is not offered.
				console.warn('[timeline/input] a connected computer did not answer', (error as { code?: unknown } | null)?.code);
				return [];
			}
		})
	);
	localAgents.choices = offers.flat();
}

/** One entry per program and computer; its folder is the chosen one, else the first. */
export function agentsByComputer(choices: AgentChoice[], chosen: AgentChoice | null): { computer: string; agents: AgentChoice[] }[] {
	const computers = [...new Set(choices.map((choice) => choice.computer))];
	return computers.map((computer) => ({
		computer,
		agents: (['claude', 'codex'] as const).flatMap((agent) => {
			const there = choices.filter((choice) => choice.computer === computer && choice.agent === agent);
			return there.find((choice) => choice.sourceId === chosen?.sourceId) ?? there[0] ?? [];
		})
	}));
}

/** The folders of the same computer in which the chosen program can work. */
export const foldersFor = (choices: AgentChoice[], chosen: AgentChoice): AgentChoice[] =>
	choices.filter((choice) => choice.computer === chosen.computer && choice.agent === chosen.agent);

export const sameAgent = (a: AgentChoice | null, b: AgentChoice): boolean => a?.agent === b.agent && a.computer === b.computer;
