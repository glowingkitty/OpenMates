/**
 * `localAgents` unit protocol of the shared Rust core Worker: agent programs
 * (Claude Code, Codex) on the person's paired computer. The core
 * (browser_local_agents.rs) sends, reads and folds; these types only carry its
 * JSON across the unit port. Failures arrive as the host's or core's stable codes.
 */
export type LocalAgentKind = 'claude' | 'codex';
export type LocalAgentOutcome = 'completed' | 'stopped' | 'usage_limit' | 'rate_limited' | 'signed_out' | 'failed';

/** One visible part of a run (`AgentPart` of the core). */
export type LocalAgentPart =
	| { part: 'user'; text: string }
	| { part: 'text'; item: string; text: string; model?: string }
	| { part: 'step'; item: string; tool: string; target: string; state: string }
	| { part: 'question'; question: string; action: string; paths: string[]; detail: string; allowed: boolean | null }
	| { part: 'notice'; outcome: LocalAgentOutcome; message: string | null; resets_at: number | null };

/** One step of an answer (`TurnStep`); `embed` is the id its text refers to. */
export interface LocalAgentStep {
	embed: string;
	kind: 'command' | 'write' | 'read' | 'search' | 'other';
	target: string;
	state: 'running' | 'completed' | 'failed' | 'declined';
}

/** One question and its answer as messages of an ordinary chat (`AgentTurn`). */
export interface LocalAgentTurn {
	question_id: string;
	question: string;
	answer_id: string;
	answer: string;
	steps: LocalAgentStep[];
	answered_by?: string;
	finished: boolean;
	outcome?: LocalAgentOutcome;
	/** Unix seconds when a reached limit resets. */
	resets_at?: number;
	/** False only when certainly nothing was changed for this question. */
	changed: boolean;
}

/** A run as the core folded it (`AgentView` and its turns). */
export interface LocalAgentRun {
	parts: LocalAgentPart[];
	next: number;
	working: boolean;
	gap: boolean;
	/** Unix seconds at which the run goes on by itself. */
	later?: number;
	model?: string;
	turns: LocalAgentTurn[];
}

/** What a connected computer offers (`AgentOffer`). */
export interface LocalAgentOffer {
	computer: string;
	agents: LocalAgentKind[];
	/** Whether a program itself reports a sign-in there; one that reports nothing is missing. */
	signed_in?: Partial<Record<LocalAgentKind, boolean>>;
}

/** Which folder on which computer a run works in. */
export interface LocalAgentPlace {
	projectId: string;
	sourceId: string | null;
	runId: string;
}

export type LocalAgentCommand =
	| { action: 'start'; agent: LocalAgentKind; text: string }
	| { action: 'send'; text: string }
	| { action: 'answer'; question: string; allow: boolean }
	/** Goes on by itself at this time (Unix seconds); the computer keeps the appointment. */
	| { action: 'go_on'; at: number }
	| { action: 'stop' };

export type LocalAgentProtocol = {
	/** Name of the connected computer and the programs installed on it. */
	offer: { request: Omit<LocalAgentPlace, 'runId'>; response: LocalAgentOffer };
	/** Ends what runs in the folder and removes its connection; an explicit action of the person. */
	disconnect: { request: { projectId: string; sourceId: string }; response: null };
	/** An explicit action of the person; `commandId` makes a repeated send harmless. */
	command: {
		request: LocalAgentPlace & { chatId: string | null; commandId: string; command: LocalAgentCommand };
		response: { agent: LocalAgentKind; working: boolean; last: number; later?: number };
	};
	/** The run with its newest events; the first read of a run restores it completely. */
	read: { request: LocalAgentPlace; response: LocalAgentRun };
	/** The checked picture the agent wrote for its last answer; null when it is missing or refused. */
	picture: { request: { runId: string; language: string }; response: unknown };
};

export const LOCAL_AGENT_UNIT_CLOSE = Object.freeze({ v: 1, type: 'local_agent_close' });
export function isLocalAgentUnitClose(value: unknown): boolean {
	const data = value as { v?: unknown; type?: unknown } | null;
	return data?.v === 1 && data.type === 'local_agent_close';
}
