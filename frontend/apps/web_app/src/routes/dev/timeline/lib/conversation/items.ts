/**
 * Builds the items of the one conversation (drawer) from the decrypted messages of the
 * conversation chat. Real data only:
 * - user and assistant messages become "me" bubbles and answers,
 * - voice_call system events become the "Call at 16:40, 2 minutes" dividers,
 * - chat orchestration events of a turn (started / sent / report / finished / waiting)
 *   become the "In this answer" cards of that turn's answer (max 3, may be none),
 * - other gaps get a day divider ("Today, 11:05").
 * "Switched to <project>" items come only from the orchestrator's own project events
 * (orchestratorEvents.ts); nothing here guesses a project switch.
 */
import type { Message } from '@openmates/ui/src/types/chat';
import { parseVoiceCallHistoryEvent } from '@openmates/ui/src/services/voiceCallLifecycleEvent';
import type { OrchestrationEvent } from '@openmates/ui/src/services/rustCore/crypto/orchestrationOps';
import { parseOrchestratorEvent, type CardRelation } from './orchestratorEvents';
import { plainText } from './plainText';
import { S } from './strings';

/** One chat an answer started, changed or talked about. */
export interface AnswerCard {
	chatId: string;
	/** Title from the orchestration event; the drawer prefers the card's current title. */
	title: string | null;
	/** Last orchestration action seen for that chat in this turn, or what the orchestrator says it did. */
	action: OrchestrationEvent['action'] | CardRelation;
}

export type ConversationItem =
	| { kind: 'divider'; id: string; text: string }
	/** `withFiles`: pictures or files are part of `markdown`, also when there are no words. */
	| { kind: 'user'; id: string; text: string; markdown: string; withFiles: boolean; time: number }
	| {
			kind: 'answer';
			id: string;
			text: string;
			/** Raw markdown, for "Say it again". */
			markdown: string;
			/** Nothing in it is plain words (a question to answer, a result): the drawer draws `markdown`. */
			rich: boolean;
			time: number;
			streaming: boolean;
			cards: AnswerCard[];
	  }
	| { kind: 'switch'; id: string; projectId: string | null; name: string };

export type EventParser = (content: string) => Promise<OrchestrationEvent | null>;

const MAX_CARDS = 3;
/** A picture or file inside a message, as the send path stores it. */
const EMBED = /"embed_ids?"\s*:/;
const GAP_SECONDS = 60 * 60;

const CARD_ACTIONS: ReadonlySet<OrchestrationEvent['action']> = new Set([
	'started',
	'sent',
	'report',
	'finished',
	'waiting_for_user'
]);

function clock(seconds: number): string {
	return new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** "Today, 11:05", "Yesterday, 09:10", else "Mon 21 Dec, 09:10". */
export function dayLabel(seconds: number, now = Date.now()): string {
	const d = new Date(seconds * 1000);
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);
	const day = new Date(d);
	day.setHours(0, 0, 0, 0);
	const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
	const time = clock(seconds);
	if (diff === 0) return S.today(time);
	if (diff === 1) return S.yesterday(time);
	const date = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
	return S.onDay(date.replace(',', ''), time);
}

/**
 * "Call at 16:40, 2 minutes"; the running call reads "Call, now". A call whose end was never
 * saved (the page was closed right after hanging up) reads "Call at 16:40", without a length.
 */
export function callLabel(startedAt: number, activeSeconds: number | null, running: boolean): string {
	if (activeSeconds === null) return running ? S.callNow : S.callAt(clock(startedAt));
	const minutes = Math.max(1, Math.round(activeSeconds / 60));
	return minutes === 1 ? S.callOneMinute(clock(startedAt)) : S.callMinutes(clock(startedAt), minutes);
}

function byTime(a: Message, b: Message): number {
	return a.created_at - b.created_at || a.message_id.localeCompare(b.message_id);
}

/**
 * Turns messages into drawer items. `streaming` maps assistant message ids to text that is
 * still arriving (newer than the stored message), `generating` names the ones not finished,
 * `callRunning` says that a call is going on in this conversation (always its last one).
 */
export async function buildItems(
	messages: readonly Message[],
	parseEvent: EventParser,
	streaming: ReadonlyMap<string, string> = new Map(),
	generating: ReadonlySet<string> = new Set(),
	callRunning = false
): Promise<ConversationItem[]> {
	const sorted = [...messages].sort(byTime);
	const callEnds = new Map<string, number>();
	let lastCallId: string | null = null;
	for (const m of sorted) {
		if (m.role !== 'system' || !m.content) continue;
		const call = parseVoiceCallHistoryEvent(m.content);
		if (call?.action === 'started') lastCallId = call.call_id;
		if (call?.action === 'ended') callEnds.set(call.call_id, call.active_elapsed_seconds);
	}

	const items: ConversationItem[] = [];
	let lastTime = 0;
	let inCallUntilEnd = false;
	/** Cards of the current turn (since the last user message), waiting for or added to its answer. */
	let turnCards: AnswerCard[] = [];
	let turnAnswer: Extract<ConversationItem, { kind: 'answer' }> | null = null;
	/** Cards the orchestrator named itself, by answer; its list (also an empty one) wins. */
	const namedCards = new Map<string, AnswerCard[]>();

	const addCard = (event: OrchestrationEvent) => {
		if (!CARD_ACTIONS.has(event.action)) return;
		const known = turnCards.find((c) => c.chatId === event.chat_id);
		if (known) {
			known.action = event.action;
			known.title = event.title ?? known.title;
		} else turnCards.push({ chatId: event.chat_id, title: event.title, action: event.action });
		if (turnAnswer) turnAnswer.cards = turnCards.slice(0, MAX_CARDS);
	};

	for (const m of sorted) {
		const content = m.content ?? '';
		if (m.role === 'system') {
			const call = parseVoiceCallHistoryEvent(content);
			if (call?.action === 'started') {
				const end = callEnds.get(call.call_id);
				const running = callRunning && call.call_id === lastCallId;
				items.push({ kind: 'divider', id: m.message_id, text: callLabel(call.created_at, end ?? null, running) });
				inCallUntilEnd = true;
				lastTime = call.created_at;
				continue;
			}
			if (call?.action === 'ended') {
				inCallUntilEnd = false;
				continue;
			}
			if (call) continue;
			const own = parseOrchestratorEvent(content);
			if (own?.type === 'orchestrator_project_switch') {
				// The name is looked up on this device (api.svelte.ts).
				items.push({ kind: 'switch', id: m.message_id, projectId: own.projectId, name: '' });
				continue;
			}
			if (own) {
				namedCards.set(
					own.messageId,
					own.cards.map((c) => ({ chatId: c.chatId, title: null, action: c.relation }))
				);
				continue;
			}
			const event = await parseEvent(content);
			if (event) addCard(event);
			continue;
		}
		if (m.role === 'user') {
			const text = plainText(content);
			const withFiles = EMBED.test(content);
			if (!text && !withFiles) continue;
			if (!inCallUntilEnd && (lastTime === 0 || m.created_at - lastTime > GAP_SECONDS)) {
				items.push({ kind: 'divider', id: `d-${m.message_id}`, text: dayLabel(m.created_at) });
			}
			turnCards = [];
			turnAnswer = null;
			items.push({ kind: 'user', id: m.message_id, text, markdown: content, withFiles, time: m.created_at });
			lastTime = m.created_at;
			continue;
		}
		const live = streaming.get(m.message_id);
		const markdown = live && live.length >= content.length ? live : content;
		const text = plainText(markdown);
		const rich = !text && markdown.trim() !== '' && !generating.has(m.message_id);
		if (!text && !rich) continue;
		const answer: Extract<ConversationItem, { kind: 'answer' }> = {
			kind: 'answer',
			id: m.message_id,
			text,
			markdown,
			rich,
			time: m.created_at,
			streaming: generating.has(m.message_id),
			cards: turnCards.slice(0, MAX_CARDS)
		};
		turnAnswer = answer;
		items.push(answer);
		lastTime = m.created_at;
	}
	// An answer that is still arriving is not stored yet; show the words that arrived so far.
	const seen = new Set(sorted.map((m) => m.message_id));
	for (const [id, markdown] of streaming) {
		const text = plainText(markdown);
		if (seen.has(id) || !text) continue;
		items.push({
			kind: 'answer',
			id,
			text,
			markdown,
			rich: false,
			time: Math.floor(Date.now() / 1000),
			streaming: generating.has(id),
			cards: turnCards.slice(0, MAX_CARDS)
		});
	}
	for (const item of items) {
		const named = item.kind === 'answer' ? namedCards.get(item.id) : undefined;
		if (named && item.kind === 'answer') item.cards = named.slice(0, MAX_CARDS);
	}
	return items;
}

/** The newest answer, shown large with "Say it again". */
export function lastAnswer(items: readonly ConversationItem[]): Extract<ConversationItem, { kind: 'answer' }> | undefined {
	for (let i = items.length - 1; i >= 0; i -= 1) {
		const item = items[i];
		if (item.kind === 'answer') return item;
	}
	return undefined;
}
