/**
 * Page client of the shared Worker's `localAgents` unit (VITE_OPENMATES_RUST_CORE
 * builds only). No logic here: the core sends the commands over the encrypted
 * Project relay, reads the run and checks its picture; failures reject with the
 * stable code of the host or the core.
 * Specification: assertions projects.local-agents.*.
 */
import { requireSharedRustCore, type SharedRustCore } from '../host/sharedCoreRegistry';
import { createUnitPort, UnitPortError, type UnitPort } from '../host/unitPort';
import { withServerSession } from './projectTimelineClient';
import {
	LOCAL_AGENT_UNIT_CLOSE, type LocalAgentCommand, type LocalAgentOffer, type LocalAgentPlace, type LocalAgentProtocol, type LocalAgentRun
} from './localAgentProtocol';

export const LOCAL_AGENTS_ENABLED: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === '1';

const BIND_WAIT_MS = 15_000;
const BIND_POLL_MS = 50;
/** Starting the program takes the computer up to 45 s; a wait for the shared client comes on top. */
const COMMAND_TIMEOUT_MS = 60_000;
const READ_TIMEOUT_MS = 30_000;

interface Opened { core: SharedRustCore; generation: number; unit: UnitPort<LocalAgentProtocol>; close(): void }
let current: { generation: number; opening: Promise<Opened> } | null = null;

async function boundGeneration(core: SharedRustCore): Promise<number> {
	const deadline = Date.now() + BIND_WAIT_MS;
	while (core.generation === null) {
		if (Date.now() >= deadline) throw new UnitPortError('local_agents_not_bound');
		await new Promise((resolve) => setTimeout(resolve, BIND_POLL_MS));
	}
	return core.generation;
}

async function open(core: SharedRustCore, generation: number): Promise<Opened> {
	const raw = await core.openUnit('localAgents');
	const unit = createUnitPort<LocalAgentProtocol>(raw);
	let stopCrash = () => {};
	const close = () => {
		stopCrash();
		if (unit.closed) return;
		raw.postMessage(LOCAL_AGENT_UNIT_CLOSE);
		unit.close();
	};
	stopCrash = core.onCrash(close);
	return { core, generation, unit, close };
}

async function unit(): Promise<UnitPort<LocalAgentProtocol>> {
	if (!LOCAL_AGENTS_ENABLED) throw new UnitPortError('local_agents_unavailable');
	const core = requireSharedRustCore();
	const generation = await boundGeneration(core);
	if (current?.generation === generation) {
		const opened = await current.opening;
		if (opened.core === core && !opened.unit.closed) return opened.unit;
	}
	const stale = current;
	stale?.opening.then((opened) => opened.close(), () => undefined);
	const opening = open(core, generation);
	current = { generation, opening };
	opening.catch(() => { if (current?.opening === opening) current = null; });
	return (await opening).unit;
}

async function call<K extends keyof LocalAgentProtocol & string>(op: K,
	payload: LocalAgentProtocol[K]['request'], timeoutMs: number): Promise<LocalAgentProtocol[K]['response']> {
	const core = requireSharedRustCore();
	const release = core.hold();
	try {
		return await withServerSession(async () => (await unit()).request(op, payload, { timeoutMs }));
	} finally {
		release();
	}
}

/** What the computer of a connected folder is called and which agents are installed there. */
export function localAgentOffer(projectId: string, sourceId: string): Promise<LocalAgentOffer> {
	return call('offer', { projectId, sourceId }, READ_TIMEOUT_MS);
}

/** Ends what runs in this folder and removes its connection to OpenMates; the files stay. */
export async function disconnectLocalAgent(projectId: string, sourceId: string): Promise<void> {
	await call('disconnect', { projectId, sourceId }, READ_TIMEOUT_MS);
}

/** Sends an explicit action of the person to the agent; the same `commandId` is carried out once. */
export function sendLocalAgentCommand(place: LocalAgentPlace, chatId: string | null, commandId: string,
	command: LocalAgentCommand): Promise<LocalAgentProtocol['command']['response']> {
	return call('command', { ...place, chatId, commandId, command }, COMMAND_TIMEOUT_MS);
}

/** The run with its newest events; waits briefly for news. */
export function readLocalAgentRun(place: LocalAgentPlace): Promise<LocalAgentRun> {
	return call('read', place, READ_TIMEOUT_MS);
}

/** The checked picture data the agent wrote for its last answer; null: ask the picture service. */
export function localAgentPicture(runId: string, language: string): Promise<unknown> {
	return call('picture', { runId, language }, READ_TIMEOUT_MS);
}
