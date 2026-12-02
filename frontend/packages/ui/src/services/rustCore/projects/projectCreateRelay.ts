/**
 * Web relay of assistant-initiated Project creation (`openmates.project_create_request`
 * v1; projects.creation.assistant-inferred). The Rust core (`Client::project_create_step`,
 * shared Worker `projectFileJobs` unit) validates the request, creates the encrypted
 * Project and its default focus and decides the report; this module only feeds it the
 * server frames and sends the returned `project_create_result` on the main socket.
 * Payloads are never logged.
 */
import { setProjectCreateRequestsCapabilityEnabled } from '../../../config/api';
import { webSocketService } from '../../websocketService';
import { stepProjectCreate } from './projectFileJobsClient';
import type { ProjectCreateEventKind, ProjectCreateResult } from './projectFileJobsProtocol';
import { projectCreationLocations, type ProjectCreationLocation } from '../../../stores/projectCreationLocations';

const CREATE_FRAMES = ['project_create_requested', 'project_create_confirmed', 'project_create_error'] as const;

export interface ProjectCreateRelayDeps {
	step(kind: ProjectCreateEventKind, event: Record<string, unknown>): Promise<ProjectCreateResult | null>;
	send(type: string, payload: unknown): Promise<void>;
	on(type: string, handler: (payload: unknown) => void): void;
	off(type: string, handler: (payload: unknown) => void): void;
	setCapability(enabled: boolean): void;
}

const defaultDeps: ProjectCreateRelayDeps = {
	step: stepProjectCreate,
	send: (type, payload) => webSocketService.sendMessage(type, payload),
	on: (type, handler) => webSocketService.on(type, handler),
	off: (type, handler) => webSocketService.off(type, handler),
	setCapability: setProjectCreateRequestsCapabilityEnabled
};

/** Stable error code for the log; never the message. */
function codeOf(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'project_create_failed';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Registers the creation frame handlers and enables the `project_create_requests`
 * capability. Install it before the Project agent clients: their reconnect then
 * advertises both. Returns the uninstall function.
 */
export function installProjectCreateRelay(deps: ProjectCreateRelayDeps = defaultDeps): () => void {
	// One chat at a time in arrival order, so a confirm or error frame never
	// overtakes the request it answers.
	let queue: Promise<void> = Promise.resolve();
	let stopped = false;
	const requests = new Set<string>();
	const show = (entry: ProjectCreationLocation) => {
		requests.add(entry.requestId);
		projectCreationLocations.update((current) => ({ ...current, [entry.requestId]: entry }));
	};
	const remove = (id: string) => {
		requests.delete(id);
		projectCreationLocations.update((current) => {
			const { [id]: _removed, ...rest } = current;
			return rest;
		});
	};
	const handlers = CREATE_FRAMES.map((kind) => {
		const handler = (payload: unknown) => {
			if (!isRecord(payload)) return;
			queue = queue.then(async () => {
				if (stopped) return;
				const id = typeof payload.request_id === 'string' ? payload.request_id : '';
				const chatId = typeof payload.chat_id === 'string' ? payload.chat_id : '';
				const action = payload.pending_client_action;
				if (kind === 'project_create_requested' && id && chatId && !requests.has(id) && isRecord(action)
					&& !action.location_picker && action.location !== 'machine') {
					show({ chatId, requestId: id, name: '', machines: [], selected: 'cloud', countdownSeconds: 0 });
				}
				if (kind !== 'project_create_requested' && id) remove(id);
				const result = await deps.step(kind, payload);
				if (!result || stopped) return;
				if (result.status === 'choose_location' && Array.isArray(result.machines)
					&& result.machines.length && typeof result.name === 'string' && typeof result.countdown_seconds === 'number') {
					const entry: ProjectCreationLocation = {
						chatId, requestId: id, name: result.name, machines: result.machines,
						countdownSeconds: result.countdown_seconds,
					};
					let submitted = false;
					entry.choose = (destination) => {
						if (stopped || submitted || !requests.has(id)) return;
						submitted = true;
						show({ ...entry, selected: destination, choose: undefined });
						queue = queue.then(async () => {
							if (stopped || !requests.has(id)) return;
							const report = await deps.step('project_create_location_selected', {
								chat_id: chatId, request_id: id, destination,
							});
							if (report && !stopped) await deps.send('project_create_result', report);
						}).catch((error) => {
							remove(id);
							console.warn('[ProjectCreate] location selection failed', codeOf(error));
						});
					};
					show(entry);
					return;
				}
				await deps.send('project_create_result', result);
			}).catch((error) => console.warn(`[ProjectCreate] ${kind} failed`, codeOf(error)));
		};
		deps.on(kind, handler);
		return [kind, handler] as const;
	});
	deps.setCapability(true);
	return () => {
		stopped = true;
		for (const request of requests) remove(request);
		for (const [kind, handler] of handlers) deps.off(kind, handler);
		deps.setCapability(false);
	};
}
