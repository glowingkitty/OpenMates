/**
 * `localAgents` namespace installer of the shared Rust core Worker. Marshalling
 * only: commands and reads run on the admitted client of the bound `core` lease;
 * the core folds the events and checks the picture. The client is shared with
 * everything else the app does, so one read waits only briefly for news and
 * gives it back in between. Runs live here in memory and are never stored.
 */
import { traceWorker } from '../workerTrace';
import type { UnitInstallContext } from '../host/sharedWorkerProtocol';
import { serveUnitPort, UnitRefusal, type UnitHandlers } from '../host/unitPort';
import { borrowCoreClient } from '../drafts/coreClientBorrow';
import type { CoreBorrowRefusal, CoreClientBorrow } from '../drafts/coreClientBorrow';
import { isLocalAgentUnitClose, type LocalAgentPlace, type LocalAgentProtocol } from './localAgentProtocol';

const BORROW_TIMEOUT_MS = 10_000;
/** How long one read may keep the shared client while the agent has nothing new. */
export const LOCAL_AGENT_READ_WAIT_MS = 400;
/** Runs kept folded at once; an older one is read again from its beginning. */
const MAX_RUNS = 8;

/** BrowserAgentRun of browser_local_agents.rs. */
export interface LocalAgentFold {
	next(): number;
	apply(page: string): string;
	turns(run: string): string;
	picture(language: string): string | undefined;
	free(): void;
}

/** BrowserCoreClient exports of browser_local_agents.rs (JSON strings). */
export interface LocalAgentClient {
	local_agent_run(): LocalAgentFold;
	local_agent_offer(handle: string, generation: number, project: string, source: string | undefined): Promise<string>;
	local_agent_disconnect(handle: string, generation: number, project: string, source: string): Promise<void>;
	local_agent_command(handle: string, generation: number, project: string, source: string | undefined,
		chat: string | undefined, run: string, commandId: string, command: string): Promise<string>;
	local_agent_events(handle: string, generation: number, project: string, source: string | undefined,
		run: string, after: number, waitMs: number): Promise<string>;
}

export interface LocalAgentDeps {
	borrow(principal: string, signal: AbortSignal, timeoutMs: number): Promise<CoreClientBorrow | CoreBorrowRefusal>;
}

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/** Core rejections are stable code strings; keep them, never internal text. */
function code(error: unknown): string {
	if (error instanceof UnitRefusal) return error.code;
	const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
	return CODE.test(raw) ? raw : 'local_agent_failed';
}

const given = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function placeOf(payload: unknown): LocalAgentPlace {
	const { projectId, sourceId, runId } = (payload ?? {}) as Partial<LocalAgentPlace>;
	if (!given(projectId) || !given(runId)) throw new UnitRefusal('invalid_request');
	return { projectId, runId, sourceId: given(sourceId) ? sourceId : null };
}

const defaultDeps = (): LocalAgentDeps => ({
	borrow: (principal, signal, timeoutMs) => {
		traceWorker('borrow', 'local-agents');
		return borrowCoreClient(principal, signal, timeoutMs);
	}
});

export function createLocalAgentHandlers(principal: string, deps: LocalAgentDeps, lifetime: AbortSignal):
	{ handlers: UnitHandlers<LocalAgentProtocol>; clear(): void } {
	const runs = new Map<string, LocalAgentFold>();

	async function withClient<T>(use: (client: LocalAgentClient, handle: string, generation: number) => Promise<T>): Promise<T> {
		const borrow = await deps.borrow(principal, lifetime, BORROW_TIMEOUT_MS);
		if (borrow === 'none') throw new UnitRefusal('not_admitted');
		if (borrow === 'busy') throw new UnitRefusal('core_busy');
		if (borrow === 'local') throw new UnitRefusal('local_session');
		try {
			return await use(borrow.client as unknown as LocalAgentClient, borrow.status.handle, borrow.status.generation);
		} catch (error) {
			throw new UnitRefusal(code(error));
		} finally {
			borrow.release();
		}
	}

	function foldOf(client: LocalAgentClient, runId: string): LocalAgentFold {
		const known = runs.get(runId);
		const run = known ?? client.local_agent_run();
		// The one used last goes to the end, so the first is the longest unused.
		runs.delete(runId);
		runs.set(runId, run);
		for (const [id, old] of runs) {
			if (runs.size <= MAX_RUNS) break;
			runs.delete(id);
			old.free();
		}
		return run;
	}

	return {
		clear() {
			for (const run of runs.values()) run.free();
			runs.clear();
		},
		handlers: {
			async offer(payload) {
				const { projectId, sourceId } = (payload ?? {}) as { projectId?: unknown; sourceId?: unknown };
				if (!given(projectId)) throw new UnitRefusal('invalid_request');
				return withClient(async (client, handle, generation) =>
					JSON.parse(await client.local_agent_offer(handle, generation, projectId, given(sourceId) ? sourceId : undefined)));
			},
			async disconnect(payload) {
				const { projectId, sourceId } = (payload ?? {}) as { projectId?: unknown; sourceId?: unknown };
				if (!given(projectId) || !given(sourceId)) throw new UnitRefusal('invalid_request');
				return withClient(async (client, handle, generation) => {
					await client.local_agent_disconnect(handle, generation, projectId, sourceId);
					return null;
				});
			},
			async command(payload) {
				const place = placeOf(payload);
				const { chatId, commandId, command } = payload as { chatId?: unknown; commandId?: unknown; command?: unknown };
				if (!given(commandId) || !command || typeof command !== 'object') throw new UnitRefusal('invalid_request');
				return withClient(async (client, handle, generation) =>
					JSON.parse(await client.local_agent_command(handle, generation, place.projectId, place.sourceId ?? undefined,
						given(chatId) ? chatId : undefined, place.runId, commandId, JSON.stringify(command))));
			},
			async read(payload) {
				const place = placeOf(payload);
				return withClient(async (client, handle, generation) => {
					const run = foldOf(client, place.runId);
					const page = await client.local_agent_events(handle, generation, place.projectId, place.sourceId ?? undefined,
						place.runId, run.next(), LOCAL_AGENT_READ_WAIT_MS);
					const view = JSON.parse(run.apply(page));
					return { ...view, turns: JSON.parse(run.turns(place.runId)) };
				});
			},
			async picture(payload) {
				const { runId, language } = (payload ?? {}) as { runId?: unknown; language?: unknown };
				if (!given(runId) || !given(language)) throw new UnitRefusal('invalid_request');
				const picture = runs.get(runId)?.picture(language);
				return picture === undefined ? null : JSON.parse(picture);
			}
		}
	};
}

export function installLocalAgentUnit(context: UnitInstallContext, deps: LocalAgentDeps = defaultDeps()): () => void {
	const principal = context.principal;
	if (context.ports.length !== 1 || !principal) throw new Error('unavailable');
	const port = context.ports[0];
	const { handlers, clear } = createLocalAgentHandlers(principal, deps, context.signal);
	const stop = serveUnitPort<LocalAgentProtocol>(port, handlers);
	let disposed = false;
	const dispose = () => {
		if (disposed) return;
		disposed = true;
		port.removeEventListener('message', control);
		stop();
		clear();
		port.close();
	};
	function control(event: MessageEvent<unknown>): void {
		if (isLocalAgentUnitClose(event.data)) dispose();
	}
	port.addEventListener('message', control);
	context.signal.addEventListener('abort', dispose, { once: true });
	return dispose;
}
