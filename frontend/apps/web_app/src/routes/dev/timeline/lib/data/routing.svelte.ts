/**
 * Which card a typed sentence belongs to, and sending it there. The rules live in the Rust core
 * (packages/openmates-rust/src/client/orchestrator_moment.rs, orchestrator_route.rs); this file
 * collects what the device knows, asks once, and carries the route out.
 *
 * Only the device that sends does this, and only with the person's clear yes. Without it no
 * sentence, card or project name leaves the device for a decision, and nothing here changes anything.
 */
import { listProjects } from '@openmates/ui/src/services/projectService';
import { redactTextForRouting } from '@openmates/ui/src/components/enter_message/handlers/sendHandlers';
import {
	orchestratorNamesAnotherCard,
	orchestratorRoute,
	orchestratorRouteQuestion,
	type MomentCard,
	type OrchestratorMoment,
	type OrchestratorRoute,
	type RoutePart
} from '@openmates/ui/src/services/rustCore/crypto/orchestratorRouteOps';
import type { Message } from '@repo/ui';
import { sendPartsToCard } from '../card/api';
import { stopIfChanged } from '../conversation/ready';
import { go, nav } from '../core/nav.svelte';
import type { TimelineCard } from '../core/types';
import { sendParts, type Part } from '../input/composerSend';
import { cardById, timeline } from './cards.svelte';
import { readConsent } from './consent.svelte';
import { askWhere } from './routeQuestion';

/** Where one request of a sentence went. */
export interface RoutedPart {
	target: RoutePart['target'];
	/** Null only for `conversation`. */
	cardId: string | null;
	projectId: string | null;
	change: RoutePart['change'];
}

export interface Routed {
	/** The person's message where it was saved; null until it was. */
	messageId: string | null;
	phase: 'deciding' | 'routed' | 'asking';
	/** One per request, at most two; empty while deciding or asking. */
	parts: RoutedPart[];
	inCall: boolean;
}

export const routing = $state<{
	/** The stored answer to the consent question. Null while the back end part is off for this account. */
	consent: boolean | null;
	last: Routed | null;
}>({ consent: null, last: null });

const listeners = new Set<(routed: Routed) => void>();

/** Calls `listener` for every step of every sentence; returns the function that stops it. */
export function onRouted(listener: (routed: Routed) => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function tell(phase: Routed['phase'], parts: RoutedPart[] = [], messageId: string | null = null): void {
	const routed: Routed = { messageId, phase, parts, inCall: nav.inCall };
	routing.last = routed;
	for (const listener of listeners) listener(routed);
}

interface NowModule {
	nowCard(): { id: string; projectId: string | null } | null;
	pickedProject(): string | null;
}
interface RecordsModule {
	orchestratorRoutingContext(
		chatId: string,
		message: string
	): Promise<{ orchestrator_chat_records?: MomentCard[] }>;
}
// Parts of other areas, looked up at build time: missing means "unknown", never a guess.
const nowModules = import.meta.glob<NowModule>('./nowCard.svelte.ts');
const recordModules = import.meta.glob<RecordsModule>(
	'../../../../../../../../packages/ui/src/services/orchestratorConversation.ts'
);

async function first<T>(modules: Record<string, () => Promise<T>>): Promise<T | null> {
	const load = Object.values(modules)[0];
	return load ? load() : null;
}

const momentCard = (card: TimelineCard): MomentCard => ({
	chat_id: card.chatId ?? card.id,
	title: card.title,
	line: card.line ?? null,
	project_id: card.project?.id ?? null
});

/** The open card, else the one in Now. */
function cardInNow(now: NowModule | null): MomentCard | null {
	const id = nav.open?.kind === 'card' ? nav.open.id : now ? now.nowCard()?.id : nav.freshCardId;
	const card = id ? cardById(id) : undefined;
	return card ? momentCard(card) : null;
}

/** At most eight cards that fit the words, chosen on this device. */
async function otherCards(conversationId: string, words: string): Promise<MomentCard[]> {
	const records = await first(recordModules);
	const found = await records?.orchestratorRoutingContext(conversationId, words);
	return (found?.orchestrator_chat_records ?? []).map((record) => ({
		chat_id: record.chat_id,
		title: record.title,
		line: record.line,
		project_id: record.project_id ?? cardById(record.chat_id)?.project?.id ?? null
	}));
}

/** What this device knows, in the person's real words: it stays here. Only `safeMoment` may be asked about. */
async function momentOf(words: string, conversationId: string): Promise<OrchestratorMoment> {
	const [now, cards, projects] = await Promise.all([
		first(nowModules),
		otherCards(conversationId, words),
		listProjects().catch((error: unknown) => {
			// Without names a sentence can still find its card; new work is then filed in no project.
			console.error('[timeline/routing] reading the projects failed', error);
			return [];
		})
	]);
	return {
		message: words,
		safe_message: '',
		open_card: cardInNow(now),
		chat_open: nav.open?.kind === 'card',
		cards,
		projects: projects.map((project) => ({ id: project.project_id, name: project.name })),
		picked_project: now?.pickedProject() ?? null
	};
}

/**
 * The same moment as it may leave the device: private details are replaced in the sentence, in every
 * title and in every project name; the cards' lines stay here. All of it is checked in one pass, one
 * text per line, so that two people never get the same stand-in. Null when that did not work, and
 * then nothing may be asked.
 */
export async function safeMoment(moment: OrchestratorMoment): Promise<OrchestratorMoment | null> {
	if (!moment.message) return moment;
	const cards = [...(moment.open_card ? [moment.open_card] : []), ...moment.cards];
	const names = [...cards.map((card) => card.title), ...moment.projects.map((project) => project.name)];
	const said = [...names.map((name) => name.replace(/\s+/g, ' ')), moment.message].join('\n');
	const lines = (await redactTextForRouting(said))?.split('\n');
	// A detail found across two lines took the line break with it: nobody knows any more whose text is whose.
	if (!lines || lines.length !== said.split('\n').length) return null;
	const safeCards = cards.map((card, index) => ({ ...card, title: lines[index], line: null }));
	return {
		...moment,
		safe_message: lines.slice(names.length).join('\n'),
		open_card: moment.open_card ? safeCards[0] : null,
		cards: moment.open_card ? safeCards.slice(1) : safeCards,
		projects: moment.projects.map((project, index) => ({ ...project, name: lines[cards.length + index] }))
	};
}

/** The route of a sentence, or null when it cannot be asked for here. */
async function decide(words: string, conversationId: string, sameSender: () => boolean): Promise<OrchestratorRoute | null> {
	try {
		return await askForRoute(words, conversationId, sameSender);
	} catch (error) {
		// The sentence goes the way it went before there was routing, which reports its own errors.
		console.error('[timeline/routing] no route for this sentence', error);
		return null;
	}
}

async function askForRoute(words: string, conversationId: string, sameSender: () => boolean): Promise<OrchestratorRoute | null> {
	// Read again for every sentence: a consent withdrawn on another device while this one was
	// offline has not been reported here.
	const [stored, moment] = await Promise.all([readConsent(), momentOf(words, conversationId)]);
	if (stored?.state !== 'granted' || stored.orchestratorChatId !== conversationId) return null;
	const safe = await safeMoment(moment);
	// The privacy settings are not loaded yet, or the check failed: nothing may be sent for a decision.
	if (!safe) return null;
	const question = await orchestratorRouteQuestion(safe);
	if (!question) return orchestratorRoute(moment, null);
	// It may be withdrawn at any moment: checked last before anything leaves the device, and again
	// before the answer is used.
	if (!routing.consent) return null;
	stopIfChanged(sameSender);
	const answer = await askWhere(conversationId, question);
	if (answer.state === 'unavailable' || !routing.consent) return null;
	return orchestratorRoute(moment, answer.state === 'answered' ? answer.answers : null);
}

/** The chosen model stands in front of the words (existing mention routing) and is no part of them. */
function splitModel(text: string): { model: string; words: string } {
	const model = /^@(?:ai-model|best-model):\S+\s+/.exec(text)?.[0] ?? '';
	return { model, words: text.slice(model.length).trim() };
}

/** A sentence that waits for the answer to "which one do you mean?". */
let unplaced: string | null = null;
/** The sentence before this one, in case the person says that it went to the wrong card. */
let previous: Part[] = [];
/** What is left of a sentence whose first request went out and whose second one failed. */
let unfinished: { text: string; left: Outgoing[]; done: RoutedPart[]; messageId: string | null } | null = null;
/** Whether the account and team that said the three things above are still the active ones. */
let saidBySame: (() => boolean) | null = null;

function forget(): void {
	unplaced = null;
	previous = [];
	unfinished = null;
	saidBySame = null;
}

interface Outgoing {
	part: RoutePart;
	content: Part[];
}

/** What each card is sent. A correction sends the sentence before it, not itself. */
function outgoing(parts: RoutePart[], model: string, files: File[]): Outgoing[] {
	const waiting = unplaced;
	return parts.map((part, index) => {
		if (part.change === 'corrected' && previous.length) return { part, content: previous };
		const said = index === 0 && waiting ? `${waiting}\n\n${part.text}` : part.text;
		const content: Part[] = said ? [model + said] : [];
		return { part, content: index === 0 ? [...content, ...files] : content };
	});
}

async function sendPart(
	part: RoutePart,
	content: Part[],
	sameSender: () => boolean
): Promise<{ routed: RoutedPart; messageId: string | null }> {
	let messageId: string | null = null;
	const cardId = part.card_id ?? crypto.randomUUID();
	if (part.card_id && nav.open?.kind === 'card' && part.change === 'stays') {
		await sendPartsToCard(part.card_id, content, sameSender);
	} else {
		await sendParts(cardId, content, {
			onLocalMessage: (message: Message) => (messageId = message.message_id),
			sameSender
		});
	}
	return {
		routed: { target: part.target, cardId, projectId: part.project_id, change: part.change },
		messageId
	};
}

/** Brings the first card that is not already there into Now; an open card closes for it. */
function show(parts: RoutedPart[]): void {
	const target = parts.find((part) => part.change !== 'stays');
	if (!target) return;
	nav.freshCardId = target.cardId;
	if (nav.open) go({ open: null, view: 'timeline' });
}

/**
 * Sends a sentence to the card it belongs to. False means that the caller keeps it: the
 * conversation answers itself, has to ask which card is meant, or there is no consent.
 * `sameSender` is taken when the person sends the words (`rememberSender`). Once the account or
 * team changed, nothing more is sent, and nothing said before is used for the next one.
 */
export async function routeSaid(
	text: string,
	files: File[],
	conversationId: string,
	sameSender: () => boolean
): Promise<boolean> {
	if (saidBySame && !saidBySame()) forget();
	stopIfChanged(sameSender);
	if (!routing.consent) {
		forget();
		return false;
	}
	const openId = nav.open?.kind === 'card' ? nav.open.id : null;
	// The same words again after a failure: only what did not go out yet, without a new decision.
	if (unfinished?.text === text) {
		return sendAll(text, unfinished.left, unfinished.done, unfinished.messageId, sameSender);
	}
	unfinished = null;
	const { model, words } = splitModel(text);
	tell('deciding');
	const route = await decide(words, conversationId, sameSender);
	stopIfChanged(sameSender);
	if (!route) {
		routing.last = null;
		if (!openId) return false;
		await sendPartsToCard(openId, text ? [text, ...files] : files, sameSender);
		return true;
	}
	if (route.kind === 'ask') {
		unplaced = words;
		saidBySame = sameSender;
		tell('asking');
		return false;
	}
	if (route.parts[0].target === 'conversation') {
		tell('routed', [{ target: 'conversation', cardId: null, projectId: null, change: 'stays' }]);
		return false;
	}
	return sendAll(text, outgoing(route.parts, model, files), [], null, sameSender);
}

async function sendAll(
	text: string,
	all: Outgoing[],
	before: RoutedPart[],
	firstId: string | null,
	sameSender: () => boolean
): Promise<true> {
	const done = [...before];
	let messageId = firstId;
	saidBySame = sameSender;
	for (const [index, { part, content }] of all.entries()) {
		try {
			stopIfChanged(sameSender);
			const sent = await sendPart(part, content, sameSender);
			done.push(sent.routed);
			messageId ??= sent.messageId;
		} catch (error) {
			if (done.length) unfinished = { text, left: all.slice(index), done, messageId };
			throw error;
		}
	}
	unfinished = null;
	unplaced = null;
	previous = all.flatMap((entry) => entry.content);
	show(done);
	tell('routed', done, messageId);
	return true;
}

/**
 * True when words said in an open card may be meant for another one. Compares titles on this
 * device only; false without the consent.
 */
export async function namesAnotherCard(text: string, openId: string): Promise<boolean> {
	if (!routing.consent || !text) return false;
	const cards = timeline.all.filter((card) => card.source === 'chat').map(momentCard);
	const open = cardById(openId)?.chatId ?? openId;
	return orchestratorNamesAnotherCard(splitModel(text).words, open, cards);
}
