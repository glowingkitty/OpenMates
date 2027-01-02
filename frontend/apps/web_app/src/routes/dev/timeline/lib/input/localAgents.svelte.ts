// figma-visual-proof: not-required (what is offered only, nothing is drawn here)
/**
 * The agent programs a person can choose in the model menu: Claude Code on their own computer, and
 * Codex once it has passed a test with a real subscription (`OFFERED`). Offered are only computers that are connected now and allow agents, with the programs the
 * computer itself says are installed; everywhere else the list is empty and nothing is shown. The
 * choice counts for new chats; an existing chat keeps what answers it.
 */
import { listProjects, listProjectSources } from '@openmates/ui/src/services/projectService';
import { disconnectLocalAgent, LOCAL_AGENTS_ENABLED, localAgentOffer } from '@openmates/ui/src/services/rustCore/projects/localAgentClient';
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
	/** What the program itself reports; undefined when it reports nothing. */
	signedIn?: boolean;
}

/** Programs that passed a test with a real subscription; the others are only announced in Settings. */
const OFFERED: readonly LocalAgentKind[] = ['claude'];

/** `loaded`: the connected computers were read at least once. */
export const localAgents = $state({ choices: [] as AgentChoice[], chosen: null as AgentChoice | null, loaded: false });

/** Whether this page and its server have the switch for agents on; unknown counts as off. */
export const agentsOn = (features: { initialized: boolean; disabledById: Record<string, true> | null }): boolean =>
	LOCAL_AGENTS_ENABLED && features.initialized && features.disabledById !== null && features.disabledById['platform:local-agents'] !== true;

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
				const { computer, agents, signed_in } = await localAgentOffer(source.projectId, source.sourceId);
				return agents.filter((agent) => OFFERED.includes(agent)).map((agent) => ({ agent, computer, ...source, signedIn: signed_in?.[agent] }));
			} catch (error) {
				// A computer that does not answer is not offered.
				console.warn('[timeline/input] a connected computer did not answer', (error as { code?: unknown } | null)?.code);
				return [];
			}
		})
	);
	localAgents.choices = offers.flat();
	localAgents.loaded = true;
}

/** Ends the access to every folder of this computer; what could not be ended stays listed and rejects. */
export async function disconnectComputer(computer: string): Promise<void> {
	const folders = new Map(localAgents.choices.filter((choice) => choice.computer === computer).map((choice) => [choice.sourceId, choice]));
	for (const { projectId, sourceId } of folders.values()) {
		await disconnectLocalAgent(projectId, sourceId);
		localAgents.choices = localAgents.choices.filter((choice) => choice.sourceId !== sourceId);
	}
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
