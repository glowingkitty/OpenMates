/**
 * Chats answered by an agent program on the person's own computer, kept as
 * regular chats: the same encrypted messages, steps, title and live events as
 * every other chat. The Rust core reads the run and splits it into messages
 * with lasting ids (`localAgentClient`); this module stores and announces them.
 * What the person writes while the computer is away waits as an encrypted note in
 * the chat and is sent once the computer is back, also after a reload.
 * No OpenMates model is asked and no credits are used here.
 * Specification: assertion projects.local-agents.regular-chat.
 */
import { get, readonly, writable, type Readable, type Writable } from 'svelte/store';
import type { Message, SendEmbedDataPayload } from '../types/chat';
import { chatDB } from './db';
import { chatSyncService } from './chatSyncService';
import { handleSendEmbedDataImpl } from './chatSyncServiceHandlersAI';
import { userProfile } from '../stores/userProfile';
import { chatKeyManager } from './encryption/ChatKeyManager';
import { ensureChatKeySafeForWrite } from './chatKeyWriteGuard';
import { storeSystemEvent } from './contextEntryEvents';
import { placeChatsInProject } from './chatProjectService';
import { prepareVoiceCallChat } from './voiceCallMessages';
import { webSocketService } from './websocketService';
import { LOCAL_AGENTS_ENABLED, localAgentPicture, readLocalAgentRun, sendLocalAgentCommand } from './rustCore/projects/localAgentClient';
import type {
	LocalAgentCommand, LocalAgentKind, LocalAgentOutcome, LocalAgentPart, LocalAgentPlace, LocalAgentRun, LocalAgentStep, LocalAgentTurn
} from './rustCore/projects/localAgentProtocol';

export interface LocalAgentChat extends LocalAgentPlace {
	agent: LocalAgentKind;
	/** Names of the computer and its folder, known also while it is away. */
	computer: string;
	folder: string;
}
/** A message that is sent once the computer is back; its id makes a repeated send harmless. */
export interface WaitingMessage { id: string; action: 'start' | 'send'; text: string }
export type LocalAgentQuestion = Extract<LocalAgentPart, { part: 'question' }>;

/** What the opened chat shows besides its messages. */
export interface LocalAgentState {
	working: boolean;
	/** The permission the agent waits for. */
	question: LocalAgentQuestion | null;
	/** How the last turn ended when it did not simply complete. */
	outcome: LocalAgentOutcome | null;
	/** Unix seconds when a reached limit resets. */
	resetsAt: number | null;
	/** Unix seconds at which the agent goes on by itself. */
	later: number | null;
	/** False only when certainly nothing was changed for the newest question. */
	changed: boolean;
	/** Messages that wait for the computer, in their order. */
	waiting: WaitingMessage[];
	/** Stable code while the computer or its run cannot be reached. */
	error: string | null;
}

const LINK_TYPE = 'local_agent';
/** OpenMates answers this chat from now on. */
const END_TYPE = 'local_agent_end';
const WAITING_TYPE = 'local_agent_waiting';
const SENT_TYPE = 'local_agent_sent';
const RUNNING_KEY = 'openmates.localAgents.running';
/** Between two reads of a working agent; the server allows 180 result checks a minute, one read needs about two. */
const READ_PAUSE_MS = 250;
/** While the agent waits for the person: a press here wakes the reading at once. */
const ASKED_PAUSE_MS = 1_500;
/** While nothing happens before an appointment of the agent. */
const LATER_PAUSE_MS = 20_000;
const RETRY_MS = [1_000, 3_000, 8_000, 15_000];
const RECEIPT_TIMEOUT_MS = 15_000;
const TITLE_LENGTH = 60;
/** The host no longer knows the run; asking again changes nothing. */
const GONE = new Set(['agent_run_not_found', 'not_supported', 'source_capability_denied', 'source_not_found', 'forbidden']);
/** One try already waits ten seconds for the client. */
const BUSY_TRIES = 3;
const BUSY = new Set(['core_busy', 'not_admitted', 'local_agents_not_bound']);
/** The computer or the way to it is away; the message can wait for it. */
const AWAY = new Set(['source_offline', 'offline', 'protocol_timeout', 'source_session_changed']);
export const isAway = (code: string | null): boolean => code !== null && AWAY.has(code);
const IDLE: LocalAgentState = { working: false, question: null, outcome: null, resetsAt: null, later: null, changed: true, waiting: [], error: null };

const states = new Map<string, Writable<LocalAgentState>>();
/** Chats whose program is being started: there is no run to read yet. */
const starting = new Set<string>();
const following = new Map<string, { wake(): void }>();
/** Chats known to belong to an agent, or known not to. */
const links = new Map<string, LocalAgentChat | null>();
const linkChanges = writable(0);
/** Changes whenever a chat is given to an agent or back to OpenMates. */
export const localAgentLinkChanges: Readable<number> = readonly(linkChanges);
const sentSteps = new Map<string, string>();

const lastOf = <T>(list: readonly T[], fits: (item: T) => boolean = () => true): T | undefined => [...list].reverse().find(fits);
const seconds = (): number => Math.floor(Date.now() / 1000);
const codeOf = (error: unknown): string => {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === 'string' ? code : 'local_agent_failed';
};

function stateOf(chatId: string): Writable<LocalAgentState> {
	let state = states.get(chatId);
	if (!state) states.set(chatId, (state = writable(IDLE)));
	return state;
}

export const localAgentState = (chatId: string): Readable<LocalAgentState> => readonly(stateOf(chatId));

function link(chatId: string, chat: LocalAgentChat | null): void {
	links.set(chatId, chat);
	linkChanges.update((count) => count + 1);
}

function runningChats(): string[] {
	try {
		const ids: unknown = JSON.parse(localStorage.getItem(RUNNING_KEY) ?? '[]');
		return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
	} catch {
		return [];
	}
}

/** Only chat ids are remembered, so that a reload goes on with a working agent. */
function rememberRunning(chatId: string, running: boolean): void {
	const others = runningChats().filter((id) => id !== chatId);
	localStorage.setItem(RUNNING_KEY, JSON.stringify(running ? [...others, chatId] : others));
}

type Note = Record<string, unknown>;

/** The module's own hidden notes in a chat; null while the chat may still be on its way to this device. */
async function notesOf(chatId: string): Promise<Note[] | null> {
	const messages = await chatDB.getMessagesForChat(chatId);
	if (!messages.length) return null;
	return messages.flatMap(({ role, content }) => {
		if (role !== 'system' || !content?.includes(`"${LINK_TYPE}`)) return [];
		try {
			return [JSON.parse(content) as Note];
		} catch {
			return []; // Another system note that only mentions the word.
		}
	});
}

const words = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The agent behind a chat, from the chat's own hidden encrypted note; null for every other chat. */
export async function localAgentOf(chatId: string): Promise<LocalAgentChat | null> {
	if (!LOCAL_AGENTS_ENABLED) return null;
	const known = links.get(chatId);
	if (known !== undefined) return known;
	const notes = await notesOf(chatId);
	if (!notes) return null;
	const note = notes.some(({ type }) => type === END_TYPE) ? undefined : notes.find(({ type, agent, project_id, run_id }) =>
		type === LINK_TYPE && (agent === 'claude' || agent === 'codex') && words(project_id) && words(run_id));
	const chat = note ? { agent: note.agent as LocalAgentKind, projectId: words(note.project_id), runId: words(note.run_id),
		sourceId: words(note.source_id) || null, computer: words(note.computer), folder: words(note.folder) } : null;
	links.set(chatId, chat);
	return chat;
}

/** Messages that were written while the computer was away and have not reached it yet. */
async function waitingOf(chatId: string): Promise<WaitingMessage[]> {
	const notes = (await notesOf(chatId)) ?? [];
	const sent = new Set(notes.filter(({ type }) => type === SENT_TYPE).map(({ command_id }) => command_id));
	return notes
		.filter(({ type, command_id }) => type === WAITING_TYPE && words(command_id) && !sent.has(command_id))
		.map(({ command_id, action, text }) => ({ id: words(command_id), action: action === 'start' ? 'start' : 'send', text: words(text) }));
}

async function keepWaiting(chatId: string, message: WaitingMessage): Promise<void> {
	await storeSystemEvent(chatId, `agent-wait-${message.id}`, JSON.stringify({
		type: WAITING_TYPE, command_id: message.id, action: message.action, text: message.text
	}), seconds());
	stateOf(chatId).update((now) => ({ ...now, waiting: [...now.waiting, message] }));
}

const commandOf = (chat: LocalAgentChat, { action, text }: WaitingMessage): LocalAgentCommand =>
	action === 'start' ? { action, agent: chat.agent, text } : { action, text };

/** Sends the message that waits longest. */
async function deliver(chatId: string, chat: LocalAgentChat, message: WaitingMessage): Promise<void> {
	await sendLocalAgentCommand(chat, chatId, message.id, commandOf(chat, message));
	await storeSystemEvent(chatId, `agent-sent-${message.id}`, JSON.stringify({ type: SENT_TYPE, command_id: message.id }), seconds());
	stateOf(chatId).update((now) => ({ ...now, waiting: now.waiting.filter(({ id }) => id !== message.id) }));
}

/** Sends a message now, or keeps it until the computer is back. */
async function sendOrWait(chatId: string, chat: LocalAgentChat, message: WaitingMessage): Promise<void> {
	// Nothing overtakes a message that already waits.
	if (get(stateOf(chatId)).waiting.length || (await waitingOf(chatId)).length) return keepWaiting(chatId, message);
	try {
		await sendLocalAgentCommand(chat, chatId, message.id, commandOf(chat, message));
	} catch (error) {
		const code = codeOf(error);
		stateOf(chatId).update((now) => ({ ...now, error: code }));
		if (!isAway(code)) throw error;
		await keepWaiting(chatId, message);
	}
}

/** Starts a new chat answered by the agent in this folder. Rejects when the program did not start. */
export async function startLocalAgentChat(agent: LocalAgentKind, place: { projectId: string; sourceId: string | null; computer: string; folder: string }, text: string): Promise<string> {
	const { chatId } = await prepareVoiceCallChat(undefined, true);
	const chat: LocalAgentChat = { ...place, agent, runId: chatId };
	await storeSystemEvent(chatId, `agent-link-${chatId}`, JSON.stringify({
		type: LINK_TYPE, agent, project_id: place.projectId, source_id: place.sourceId, run_id: chatId, computer: place.computer, folder: place.folder
	}), seconds());
	link(chatId, chat);
	starting.add(chatId);
	const line = text.trim().split('\n')[0];
	try {
		await chatSyncService.sendUpdateTitle(chatId, line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line);
		await sendOrWait(chatId, chat, { id: crypto.randomUUID(), action: 'start', text });
	} finally {
		starting.delete(chatId);
	}
	goOn(chatId);
	return chatId;
}

async function chatOf(chatId: string): Promise<LocalAgentChat> {
	const chat = await localAgentOf(chatId);
	if (!chat) throw new Error('local_agent_chat_unknown');
	return chat;
}

async function command(chatId: string, action: LocalAgentCommand): Promise<void> {
	const chat = await chatOf(chatId);
	const commandId = crypto.randomUUID();
	// A press of the person is not lost because the shared client was needed elsewhere.
	for (let tried = 1; ; tried++) {
		try {
			await sendLocalAgentCommand(chat, chatId, commandId, action);
			return goOn(chatId);
		} catch (error) {
			if (codeOf(error) !== 'core_busy' || tried === BUSY_TRIES) throw error;
		}
	}
}

/** The next message of the same session. */
export async function sendToLocalAgent(chatId: string, text: string): Promise<void> {
	await sendOrWait(chatId, await chatOf(chatId), { id: crypto.randomUUID(), action: 'send', text });
	goOn(chatId);
}
/** Only for a press of the person. */
export const answerLocalAgent = (chatId: string, question: string, allow: boolean): Promise<void> =>
	command(chatId, { action: 'answer', question, allow });
export const stopLocalAgent = (chatId: string): Promise<void> => command(chatId, { action: 'stop' });
/** The computer itself goes on with the same work at this time, also with no page open. */
export const goOnLater = (chatId: string, at: number): Promise<void> =>
	command(chatId, { action: 'go_on', at: Math.max(at, seconds()) });

/**
 * OpenMates answers this chat from now on. The chat joins the Project of its folder, so that OpenMates
 * reaches the same files with the access the person gave it. `send` sends the newest question the
 * ordinary way; that costs credits. A question that had no answer yet is then taken away, so that it
 * stands in the chat once. When the sending fails, the chat stays with the agent as it was.
 */
export async function handOverToOpenMates(chatId: string, send: (question: string) => Promise<void>): Promise<void> {
	const chat = await chatOf(chatId);
	const before = get(stateOf(chatId));
	// Otherwise both would work on the same files.
	if (before.later !== null) await command(chatId, { action: 'stop' });
	const messages = (await chatDB.getMessagesForChat(chatId)).filter(({ role }) => role !== 'system');
	const newest = lastOf(messages);
	const waits = lastOf(before.waiting)?.text;
	const question = waits ?? lastOf(messages, ({ role }) => role === 'user')?.content;
	const stored = await chatDB.getChat(chatId);
	if (!question || !stored) throw new Error('local_agent_question_unknown');
	await placeChatsInProject([stored], { projectId: chat.projectId, folderId: null });
	const end = `agent-end-${chatId}-${Date.now()}`;
	await storeSystemEvent(chatId, end, JSON.stringify({ type: END_TYPE }), seconds());
	link(chatId, null);
	rememberRunning(chatId, false);
	following.get(chatId)?.wake();
	stateOf(chatId).set(IDLE);
	try {
		await send(question);
	} catch (error) {
		link(chatId, chat);
		stateOf(chatId).set({ ...before, later: null });
		await takeAway(chatId, end);
		goOn(chatId);
		throw error;
	}
	if (waits === undefined && newest?.role === 'user') await takeAway(chatId, newest.message_id);
}

async function takeAway(chatId: string, messageId: string): Promise<void> {
	await chatDB.deleteMessage(messageId);
	await chatSyncService.sendDeleteMessage(chatId, messageId);
	announce('messageDeleted', { chatId, messageId });
	announce('chatUpdated', { chat_id: chatId });
}

/** The checked picture the agent wrote for the newest answer; null: the picture service is asked. */
export async function pictureOfLocalAgent(chatId: string, language: string): Promise<unknown> {
	const chat = await localAgentOf(chatId);
	return chat ? localAgentPicture(chat.runId, language) : null;
}

function goOn(chatId: string): void {
	rememberRunning(chatId, true);
	const running = following.get(chatId);
	if (running) running.wake();
	else void followLocalAgent(chatId);
}

/** After a reload: every agent that was still working is followed again. */
export function resumeLocalAgents(): void {
	if (!LOCAL_AGENTS_ENABLED) return;
	for (const chatId of runningChats()) void followLocalAgent(chatId);
}

/** Reads the run until the agent is done and everything is stored. Once per chat; harmless to repeat. */
export async function followLocalAgent(chatId: string): Promise<void> {
	if (starting.has(chatId) || following.has(chatId)) return;
	let wake = (): void => undefined;
	let woken = false;
	following.set(chatId, { wake: () => { woken = true; wake(); } });
	const pause = (ms: number): Promise<void> => new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		wake = () => { clearTimeout(timer); resolve(); };
	});
	const state = stateOf(chatId);
	try {
		const chat = await localAgentOf(chatId);
		if (!chat) return rememberRunning(chatId, false);
		const waits = await waitingOf(chatId);
		if (waits.length) {
			rememberRunning(chatId, true);
			state.update((now) => ({ ...now, waiting: waits }));
		}
		for (let failed = 0; links.get(chatId);) {
			woken = false;
			try {
				const first = get(state).waiting[0];
				// Until it is started there is nothing to read.
				if (first?.action === 'start') await deliver(chatId, chat, first);
				const run = await readLocalAgentRun(chat);
				if (!links.get(chatId)) return;
				await show(chatId, run);
				state.update((now) => ({ ...stateFrom(run), waiting: now.waiting }));
				failed = 0;
				const next = get(state).waiting[0];
				if (!run.working && next) {
					await deliver(chatId, chat, next);
					continue;
				}
				if (!run.working && !run.later && !woken) return rememberRunning(chatId, false);
				await pause(!run.working && run.later ? LATER_PAUSE_MS : get(state).question ? ASKED_PAUSE_MS : READ_PAUSE_MS);
			} catch (error) {
				const code = codeOf(error);
				console.warn('[localAgents] following the agent failed', code);
				// The shared client was needed elsewhere: the computer is not the reason.
				if (!BUSY.has(code)) state.update((now) => ({ ...now, error: code }));
				if (GONE.has(code)) return rememberRunning(chatId, false);
				if (!woken) await pause(RETRY_MS[Math.min(failed++, RETRY_MS.length - 1)]);
			}
		}
	} finally {
		following.delete(chatId);
		if (!runningChats().includes(chatId)) announceEnd(chatId);
	}
}

function stateFrom(run: LocalAgentRun): Omit<LocalAgentState, 'waiting'> {
	const last = lastOf(run.parts);
	const open = run.parts.find((part): part is LocalAgentQuestion => part.part === 'question' && part.allowed === null);
	return {
		working: run.working,
		question: run.working ? open ?? null : null,
		outcome: last?.part === 'notice' ? last.outcome : null,
		resetsAt: last?.part === 'notice' ? last.resets_at : null,
		later: run.later ?? null,
		changed: lastOf(run.turns)?.changed ?? true,
		error: null
	};
}

const announce = (name: string, detail: Record<string, unknown>): void => {
	chatSyncService.dispatchEvent(new CustomEvent(name, { detail }));
};

function announceEnd(chatId: string): void {
	if (!chatSyncService.activeAITasks.delete(chatId)) return;
	announce('aiTaskEnded', { chatId, chat_id: chatId, taskId: chatId, status: 'completed' });
}

/** Brings the chat to the state of the run: stored questions, steps, the growing answer, stored answers. */
async function show(chatId: string, run: LocalAgentRun): Promise<void> {
	for (const turn of run.turns) {
		await store(chatId, { id: turn.question_id, role: 'user', content: turn.question });
		// The step that runs while the agent asks is the one it asks for.
		const asks = run.parts.some((part) => part.part === 'question' && part.allowed === null)
			? lastOf(turn.steps, ({ state }) => state === 'running')?.embed : undefined;
		for (const step of turn.steps) await showStep(chatId, turn, step, step.embed === asks);
		if (turn.finished) {
			if (!turn.answer) continue;
			await store(chatId, { id: turn.answer_id, role: 'assistant', content: turn.answer, question: turn.question_id, model: turn.answered_by });
			continue;
		}
		if (!chatSyncService.activeAITasks.has(chatId)) {
			chatSyncService.activeAITasks.set(chatId, { taskId: chatId, userMessageId: turn.question_id });
			announce('aiTypingStarted', { chat_id: chatId, message_id: turn.answer_id, user_message_id: turn.question_id });
		}
		if (turn.answer) announce('aiMessageChunk', {
			chat_id: chatId, message_id: turn.answer_id, user_message_id: turn.question_id,
			full_content_so_far: turn.answer, is_final_chunk: false, model_name: turn.answered_by
		});
	}
	if (!run.working) announceEnd(chatId);
}

const SKILLS: Record<LocalAgentStep['kind'], string> = {
	command: 'run_command', write: 'write_file', read: 'read_file', search: 'search_files', other: 'use_tool'
};

async function showStep(chatId: string, turn: LocalAgentTurn, step: LocalAgentStep, asks: boolean): Promise<void> {
	// An ended turn leaves no step running.
	const status = step.state === 'completed' ? 'finished' : step.state === 'running' && !turn.finished ? 'processing' : 'error';
	const shown = asks && !turn.finished ? 'asks' : status;
	if (sentSteps.get(step.embed) === shown) return;
	if (turn.finished && (await chatDB.getMessage(turn.answer_id))?.status === 'synced') return;
	// Without the owner the step is not stored and would be gone after a reload.
	const owner = get(userProfile).user_id;
	if (!owner) throw new Error('local_agent_owner_unknown');
	const now = Date.now();
	const skill = SKILLS[step.kind];
	await handleSendEmbedDataImpl(chatSyncService, {
		embed_id: step.embed, type: 'app_skill_use', status, user_id: owner, chat_id: chatId, message_id: turn.answer_id,
		content: JSON.stringify({ app_id: 'code', skill_id: skill, status, target: step.target,
			...(shown === 'asks' ? { asks: true } : {}), ...(step.state === 'declined' ? { declined: true } : {}) }),
		app_id: 'code', skill_id: skill, createdAt: now, updatedAt: now
	} as unknown as SendEmbedDataPayload);
	sentSteps.set(step.embed, shown);
}

interface Stored { id: string; role: 'user' | 'assistant'; content: string; question?: string; model?: string }

/** Saves a message; a failure here is not the computer's, so it gets a code of its own. */
async function store(chatId: string, message: Stored): Promise<void> {
	try {
		await keep(chatId, message);
	} catch (error) {
		console.warn('[localAgents] a message was not saved', codeOf(error));
		throw Object.assign(new Error('local agent message not saved'), { code: 'local_agent_not_saved', cause: error });
	}
}

/**
 * Later than the newest message: a quick answer is stored in the same second as its question, and
 * messages of one second are sorted by id, which would put the answer before the question.
 */
async function timeForNext(chatId: string): Promise<number> {
	const { messages } = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit: 1 });
	return Math.max(seconds(), (messages[0]?.created_at ?? 0) + 1);
}

/** Keeps a message here and on the server, encrypted; a message already stored is left as it is. */
async function keep(chatId: string, { id, role, content, question, model }: Stored): Promise<void> {
	const existing = await chatDB.getMessage(id);
	if (existing?.status === 'synced') return;
	const key = await chatKeyManager.getKey(chatId);
	if (!key || !(await ensureChatKeySafeForWrite(chatId, key, 'local agent message'))) throw new Error('local_agent_chat_key_unavailable');
	const message: Message = {
		message_id: id, chat_id: chatId, role, content, created_at: existing?.created_at ?? (await timeForNext(chatId)), status: 'sending',
		...(question ? { user_message_id: question } : {}), ...(model ? { model_name: model } : {})
	};
	const encrypted = await chatDB.getEncryptedFields(message, chatId);
	if (!encrypted.encrypted_content) throw new Error('local_agent_encryption_failed');
	await chatDB.saveMessage(message);
	if (!existing) announce('chatUpdated', { chat_id: chatId, newMessage: message });
	const version = await sendForStorage({
		chat_id: chatId, message_id: id, role, created_at: message.created_at, revision: 1,
		encrypted_content: encrypted.encrypted_content,
		...(encrypted.encrypted_model_name ? { encrypted_model_name: encrypted.encrypted_model_name } : {}),
		...(question ? { user_message_id: question } : {})
	});
	await chatDB.updateMessageStatus(id, 'synced');
	// The card keeps its picture for one version of the chat: without the new one it stays at the answer before.
	if (version > Number((await chatDB.getChat(chatId))?.messages_v ?? 0)) await chatDB.updateChatComponentVersion(chatId, 'messages_v', version);
	announce('chatUpdated', { chat_id: chatId, newMessage: { ...message, status: 'synced' } });
}

/** Resolves with the version the chat has on the server now; 0 when another device stored the message first. */
async function sendForStorage(message: Record<string, unknown>): Promise<number> {
	const requestId = crypto.randomUUID();
	let stop = (): void => undefined;
	const receipt = new Promise<number>((resolve, reject) => {
		const mine = (payload: unknown): payload is { request_id: string; code?: string; messages_v?: number } =>
			(payload as { request_id?: unknown } | null)?.request_id === requestId;
		const stored = (payload: unknown): void => { if (mine(payload)) resolve(payload.messages_v ?? 0); };
		const refused = (payload: unknown): void => {
			if (!mine(payload)) return;
			// Another device stored the same finished message first.
			if (payload.code === 'local_agent_message_revision_conflict') resolve(0);
			else reject(Object.assign(new Error('local agent message refused'), { code: payload.code }));
		};
		const timer = setTimeout(() => reject(Object.assign(new Error('local agent message not confirmed'), { code: 'not_confirmed' })), RECEIPT_TIMEOUT_MS);
		webSocketService.on('local_agent_message_confirmed', stored);
		webSocketService.on('local_agent_message_rejected', refused);
		stop = () => {
			clearTimeout(timer);
			webSocketService.off('local_agent_message_confirmed', stored);
			webSocketService.off('local_agent_message_rejected', refused);
		};
	});
	void receipt.catch(() => undefined);
	try {
		await webSocketService.sendMessage('local_agent_message_completed', { request_id: requestId, ...message });
		return await receipt;
	} finally {
		stop();
	}
}

/** True while the agent of this chat works; for callers outside a component. */
export const localAgentWorks = (chatId: string): boolean => get(stateOf(chatId)).working;
