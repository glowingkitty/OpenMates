/**
 * Timeline cards from the signed-in account's REAL chats (contract: data/cards.svelte.ts).
 *
 * Source chain, same as the existing chat list (components/chats/Chats.svelte):
 * 1. IndexedDB through `chatDB.getAllChats` (phased sync writes up to the first ~1000 chats'
 *    metadata there; re-read after every sync phase and local change).
 * 2. Older chats the server holds beyond that come from `chatSyncService.sendLoadMoreChats`
 *    -> `load_more_chats_ready`; those exist in memory only, so they are kept here.
 * Titles are decrypted on this device with the chat key (`chatMetadataCache`). State is
 * "running" while the chat is processing (`runningChatIds`) or waits for its first answer, else
 * "needs you" when its stored card details hold a question that is still open
 * (`cardMetaState.ts`) or the server did not take its question (`unsent.svelte.ts`), else "done".
 * Chats without card details show only what the chat itself has. Nothing is invented. A visitor's
 * chats are the ones the app keeps on this device for this tab (`anonymousChatStorage`); there is
 * no server list behind them. Incognito chats of this tab stand beside the saved ones (`incognitoCards.ts`).
 */
import { get } from 'svelte/store';
import { locale } from 'svelte-i18n';
import { chatDB, chatSyncService, userProfile, websocketStatus, phasedSyncState, type Chat } from '@repo/ui';
import { isLegalChat, isPublicChat } from '@repo/ui/demo_chats';
import { activeTeamId } from '@openmates/ui/src/stores/teamStore';
import { runningChatIds } from '@openmates/ui/src/stores/chatActivityStore';
import { chatMetadataCache, CHAT_METADATA_KEY_READY_EVENT } from '@openmates/ui/src/services/chatMetadataCache';
import { knownMentionProjectName, loadFirstMessageDisplayTitle, resolveMentionProjectNames } from '@openmates/ui/src/services/chatFirstMessageTitle';
import { firstMessageDisplayTitle } from '@openmates/ui/src/utils/chatDisplayTitle';
import { anonymousChatStorage } from '@openmates/ui/src/services/anonymousChatStorage';
import { hiddenChatService } from '@openmates/ui/src/services/hiddenChatService';
import { PROJECTS_CHANGED_EVENT } from '@openmates/ui/src/services/projectBrowserEvents';
import { pickNow, type CardMeta, type TimelineCard, type TimelineSections } from '../core/types';
import { landed, nav } from '../core/nav.svelte';
import { visitor } from '../shell/visitor.svelte';
import { forgetProjects, projectOfChat, loadProjects } from './projectList.svelte';
import { hashId } from './projectListLinks';
import { dayKeyOf, dayLabel } from './days';
import { inSteps, stillGood } from './cardsKept';
import { INCOGNITO_EVENTS, incognitoChats, incognitoLook } from './incognitoCards';
import { isSilent } from './cardsSilent';
import { hasStandIn, withHiddenWords } from './cardName';
import { sentName, titleParts } from './titleWords';
import { firstMessage } from './firstMessage';
import { AWAY_MS, freshAfter, movedOn } from './fresh';
import { T } from '../timeline/strings';
import { readCardDetails } from './cardMetaState';
import { readRefusal } from './refusal';
import { watchWorking } from './stillWorking';
import { noteLooks, reportNameless, type LookResult } from './nameFault';
import { forgetAnswered, hasUnsent, onUnsentChange } from './unsent.svelte';

/** Chats the server pages through `load_more_chats` start after the first window it syncs. */
const SERVER_PAGE_START = 100;
const SERVER_PAGE_SIZE = 20;
const LOAD_MORE_TIMEOUT_MS = 10_000;
/** After a failed page the automatic paging waits this long; the button works at once. */
const OLDER_RETRY_MS = 15_000;
/** An empty device shows "Loading" until the first sync is through, at most this long. */
const FIRST_SYNC_MAX_MS = 12_000;
/** An account without cards is asked how many chats it has; the page waits no longer than this for the answer. */
const TOTAL_MAX_MS = 3_000;
/** Chats whose key does not open yet, or whose name does not, are tried again after these waits (then on every sync event). */
const KEY_RETRY_MS = [800, 2_000, 5_000, 12_000, 30_000];

/** The newest chats, shown before the others are read; more than one screen on every device. */
const FIRST_CARDS = 40;
/** Chats read together; in between the page can draw and react. */
const READ_STEP = 40;

/** A new chat whose first message cannot be read yet is looked at again after these waits. */
const FIRST_WORDS_RETRY_MS = [400, 1_000, 2_500, 6_000, 15_000, 30_000];
/** Projects that could not be loaded are loaded once more by themselves after this wait. */
const PROJECTS_RETRY_MS = 2_000;

/** A chat sent just now counts as running until its first answer starts, at most this long. */
const FIRST_ANSWER_MS = 60_000;

/** `$state.raw` lists: they are replaced as a whole, so 1000 cards need no deep proxies. */
class TimelineState {
	ready = $state(false);
	sections = $state.raw<TimelineSections>({ past: [], running: [], next: [], forYou: [] });
	all = $state.raw<TimelineCard[]>([]);
	total = $state<number | null>(null);
	loadingOlder = $state(false);
	error = $state<string | null>(null);
	/** Chats whose stored name could not be read (yet); their cards are marked for the tests. */
	unread = $state.raw<ReadonlySet<string>>(new Set());
	/** Chats without a readable name: their cards show the beginning of the question, or no words. */
	unnamed = $state.raw<ReadonlySet<string>>(new Set());
	/** The chat that finished on this visit and stays large under Now until the person moves on (fresh.ts). */
	fresh = $state<string | null>(null);
	/** Every chat of the account is known on this device (nothing left to page in). */
	complete = $state(false);
}
export const timeline = new TimelineState();

interface Row {
	chat: Chat;
	title: string | null;
	/** The stored name could be read and is empty: a placeholder from sending, so there is no name. */
	emptyName: boolean;
	/** Without a name: the beginning of the user's first message, as everywhere in the app. */
	firstWords: string | null;
	/** The whole first message of a chat that has just begun: its card has the bubble from its first moment on. */
	message?: string;
	/** Nothing was said in this chat yet (a call that ended without a word): it gets no card. */
	empty: boolean;
	/** What the server said instead of an answer to the newest question. */
	refused?: string;
	icon?: string;
	category?: string;
	details?: CardMeta;
}

const fromDb = new Map<string, Row>();
const fromServer = new Map<string, Row>();
/** Paged-in chats whose key does not open yet (still loading, or a locked hidden chat). */
const lockedFromServer = new Map<string, Chat>();
let running = new Set<string>();
/** Every chat seen running on this page: once it stopped, it is done and not waiting. */
const hasRun = new Set<string>();
let serverOffset = SERVER_PAGE_START;
let serverHasMore = true;
let scopeTotal: number | null = null;
let olderBlockedUntil = 0;
let firstSyncDone = false;
/** The number of chats was asked for, or did not come in time. */
let totalAsked = false;
let started = false;
/** Counts starts and stops: what was read for a visitor is never shown to the account that signs in. */
let run = 0;

const ms = (t: number | undefined | null): number => (!t ? 0 : t < 1e12 ? t * 1000 : t);

const timeOf = (chat: Chat): number =>
	ms(chat.last_edited_overall_timestamp) || ms(chat.updated_at) || ms(chat.created_at);

function keep(chat: Chat): boolean {
	const team = get(activeTeamId) ?? null;
	return (
		(chat.team_id ?? null) === team &&
		!chat.parent_id &&
		!chat.is_sub_chat &&
		!chat.is_hidden &&
		!chat.is_hidden_candidate &&
		!isLegalChat(chat.chat_id) &&
		!isPublicChat(chat.chat_id)
	);
}

type Metadata = Awaited<ReturnType<typeof chatMetadataCache.getDecryptedMetadata>>;
const resultOf = (look: Metadata): LookResult => (!look ? 'nothing' : look.title ? 'name' : 'no name');

/** The encrypted name for which a chat's cached look was already dropped once. */
const renamed = new Map<string, string>();

/**
 * The first read of a chat opens its key, and a key that has just opened retires the reads in
 * progress (`retryAfterKeyReady`), so that read answers null. The second one has the key.
 * A look cached before the chat got its name (icon and category come first) would hide the name
 * for five minutes: it is dropped once per name and read again.
 */
async function lookOf(chat: Chat): Promise<Metadata> {
	const first = await chatMetadataCache.getDecryptedMetadata(chat);
	if (first && (first.title || !chat.encrypted_title)) {
		noteLooks(chat.chat_id, [resultOf(first)]);
		return first;
	}
	if (first && chat.encrypted_title && renamed.get(chat.chat_id) !== chat.encrypted_title) {
		renamed.set(chat.chat_id, chat.encrypted_title);
		chatMetadataCache.invalidateChat(chat.chat_id);
	}
	const second = await chatMetadataCache.getDecryptedMetadata(chat);
	noteLooks(chat.chat_id, [resultOf(first), resultOf(second)]);
	return second ?? first;
}

/** The chat has a name on this device that could not be shown yet. */
const nameless = (row: Row): boolean => !row.title && !row.emptyName && !!row.chat.encrypted_title;

/** What the app's database puts in place of a message it cannot read, or not yet. */
const UNREADABLE = new Set(['[Content decryption failed]', '[Decrypting...]']);

async function firstWordsOf(chatId: string): Promise<string | null> {
	try {
		// Asked before the title is made: the app remembers a title for the whole visit.
		const first = (await chatDB.getMessagesForChat(chatId)).find((message) => message.role === 'user');
		if (typeof first?.content === 'string' && UNREADABLE.has(first.content)) return null;
		const { words: said, sent } = titleParts(typeof first?.content === 'string' ? first.content : '');
		if (first && sent) {
			await resolveMentionProjectNames(said);
			return firstMessageDisplayTitle([{ role: 'user', content: withHiddenWords(said, [first]) }], knownMentionProjectName) || sentName(sent, get(locale));
		}
		const words = await loadFirstMessageDisplayTitle(chatId);
		if (!words || typeof first?.content !== 'string' || !hasStandIn(first.content)) return words;
		return firstMessageDisplayTitle([{ role: 'user', content: withHiddenWords(first.content, [first]) }], knownMentionProjectName) || null;
	} catch (error) {
		// Only the name of this one card is missing; the other chats still show.
		console.warn('[timeline] the first message for a card name could not be read:', error);
		return null;
	}
}

/** A name made by the AI repeats the stand-ins it was given for what the person hid. */
async function shownName(chatId: string, name: string | null | undefined): Promise<string | null> {
	const text = name?.trim();
	if (!text || !hasStandIn(text)) return text || null;
	return withHiddenWords(text, await chatDB.getMessagesForChat(chatId)) || null;
}

/** Only for a chat that has just begun; the messages of the others are read when their card is near the view. */
async function bubbleOf(chat: Chat): Promise<string | undefined> {
	if (Date.now() - ms(chat.created_at) >= FIRST_ANSWER_MS) return undefined;
	try {
		return (await firstMessage(chat.chat_id)) || undefined;
	} catch (error) {
		// The card's own look at the chat reads it again.
		console.warn('[timeline] the first message of a new chat could not be read:', error);
		return undefined;
	}
}

async function rowOf(chat: Chat): Promise<Row> {
	if (chat.is_incognito) return { chat, emptyName: false, empty: false, ...(await incognitoLook(chat)) };
	// The project of a chat is looked up by this hash (projectListLinks.ts).
	await hashId(chat.chat_id);
	const meta = await lookOf(chat);
	const title = await shownName(chat.chat_id, chat.title?.trim() || meta?.title);
	// An empty text was decrypted; `null` means no key or a failed decryption.
	const emptyName = !title && typeof meta?.title === 'string';
	const firstWords = title ? null : await firstWordsOf(chat.chat_id);
	return {
		chat,
		title,
		emptyName,
		// A stored name that cannot be read stays marked as a fault (`unread`), also with these words.
		firstWords,
		message: firstWords ? await bubbleOf(chat) : undefined,
		empty: !title && !firstWords && !meta?.category && (await isSilent(chat, (id) => chatDB.getMessagesForChat(id))),
		// Only a card that runs or has just finished has room for it, so no other chat is read for it.
		refused: !title || hasRun.has(chat.chat_id) ? await readRefusal(chat.chat_id) : undefined,
		icon: meta?.icon ?? undefined,
		category: meta?.category ?? undefined,
		details: await readCardDetails(chat)
	};
}

/** Icon and category of the chat itself, for cards of chats that are in no project. */
export function chatLook(id: string): { icon?: string; category?: string } | undefined {
	const row = fromDb.get(id) ?? fromServer.get(id);
	return row && (row.icon || row.category) ? { icon: row.icon, category: row.category } : undefined;
}

/** The first message of a chat that has just begun, as far as it was read together with the chat. */
export const messageWith = (id: string): string | undefined => (fromDb.get(id) ?? fromServer.get(id))?.message;

/** How long a chat sent just now may still wait for its first answer; 0 = it does not wait. */
function waitsFor({ chat, title, category, empty, refused }: Row): number {
	if (empty || refused || title || category || chat.encrypted_title || chat.encrypted_draft_md || hasRun.has(chat.chat_id)) return 0;
	return Math.max(0, ms(chat.created_at) + FIRST_ANSWER_MS - Date.now());
}

function toCard(row: Row): TimelineCard {
	const { chat, details } = row;
	const project = projectOfChat(chat.chat_id);
	const unsent = hasUnsent(chat.chat_id);
	const isRunning = !unsent && (running.has(chat.chat_id) || waitsFor(row) > 0);
	const question = isRunning ? undefined : details?.question;
	const refused = isRunning ? undefined : row.refused;
	return {
		id: chat.chat_id,
		source: 'chat',
		state: isRunning ? 'running' : question || unsent ? 'needs_you' : 'done',
		// Same order as the app's chat list. While neither the stored name nor the first message can
		// be read, or a new chat has no words (a photo), the card shows no words.
		title: row.title ?? row.firstWords ?? (nameless(row) || isRunning ? '' : 'New chat'),
		project,
		chatId: chat.chat_id,
		...(chat.is_incognito ? { incognito: true } : {}),
		time: timeOf(chat),
		line: refused ?? details?.line,
		refused: refused !== undefined,
		question,
		doneMeans: details?.doneMeans,
		progress: details?.progress
	};
}

/** Order of the cards under Running: those that need the user last, next to Now. */
export const byUrgency = (a: TimelineCard, b: TimelineCard): number =>
	Number(a.state === 'needs_you') - Number(b.state === 'needs_you') || a.time - b.time;

/**
 * Puts cards (newest first or any order) into the timeline sections: done cards by day (oldest
 * day first, oldest card first), one large card under Now while something runs, needs input or has
 * just finished (`timeline.fresh`), the other live cards as Running (needs-you last). Next and For you come from their own data (timeline/parts.ts).
 */
export function sectionsOf(cards: TimelineCard[]): TimelineSections {
	const live = cards.filter((c) => c.state === 'running' || c.state === 'needs_you');
	const now = cards.find((c) => c.id === timeline.fresh && c.state === 'done') ?? pickNow(live, nav.freshCardId ?? undefined);
	const days = new Map<string, TimelineCard[]>();
	for (const c of cards) {
		if (c.state !== 'done' || c === now) continue;
		const k = dayKeyOf(c.time);
		const list = days.get(k);
		if (list) list.push(c);
		else days.set(k, [c]);
	}
	const past = [...days.entries()]
		.map(([dayKey, list]) => {
			list.sort((a, b) => a.time - b.time);
			return { dayKey, label: dayLabel(list[0].time), cards: list };
		})
		.sort((a, b) => (a.dayKey < b.dayKey ? -1 : 1));
	const running = live.filter((c) => c !== now).sort(byUrgency);
	return { past, running, now, next: [], forYou: [] };
}

let waitTimer: ReturnType<typeof setTimeout> | null = null;
/** The chats that ran when the cards were last built. */
let ranBefore: ReadonlySet<string> = new Set();

/** The person moved on: the fresh answer goes to its day. */
function leaveFresh(): void {
	if (timeline.fresh === null) return;
	timeline.fresh = null;
	rebuild();
}

/** Watches what the person opens. The card changes its place only when nothing glides. */
function watchMovingOn(): () => void {
	const stop = $effect.root(() => {
		$effect(() => {
			const { open, view } = nav;
			if (timeline.fresh === null || !movedOn(timeline.fresh, open, view)) return;
			void landed().then(leaveFresh);
		});
	});
	let left = 0;
	const onVisible = (): void => {
		if (document.hidden) left = Date.now();
		else if (left > 0 && Date.now() - left >= AWAY_MS) leaveFresh();
	};
	document.addEventListener('visibilitychange', onVisible);
	return () => {
		stop();
		document.removeEventListener('visibilitychange', onVisible);
	};
}

/** Rebuilds `all` and `sections` from what is known. Cheap: no I/O. */
function rebuild(): void {
	const rows = new Map<string, Row>(fromServer);
	for (const [id, row] of fromDb) rows.set(id, row);
	for (const [id, row] of rows) if (row.empty && !running.has(id) && id !== nav.freshCardId) rows.delete(id);
	const cards = [...rows.values()].map(toCard).sort((a, b) => b.time - a.time);
	timeline.unread = new Set([...rows.values()].filter(nameless).map((row) => row.chat.chat_id));
	timeline.unnamed = new Set([...rows.values()].filter((row) => !row.title).map((row) => row.chat.chat_id));
	timeline.all = cards;
	timeline.fresh = freshAfter(timeline.fresh, ranBefore, cards, timeline.sections.now?.id);
	ranBefore = new Set(cards.filter((c) => c.state === 'running').map((c) => c.id));
	timeline.sections = sectionsOf(cards);

	const account = get(activeTeamId) ? undefined : get(userProfile).total_chat_count;
	timeline.total = scopeTotal ?? (typeof account === 'number' ? account : null);
	// Only the server's own paging decides that nothing is left; card counts can include local drafts.
	timeline.complete = !serverHasMore || (timeline.total !== null && timeline.total <= serverOffset);
	if (visitor.here) {
		timeline.total = rows.size;
		timeline.complete = true;
	}
	// No cards yet may mean a new account or chats that are still to come: the page waits until it is known which.
	timeline.ready ||= cards.length > 0 || (firstSyncDone && (timeline.total !== null || totalAsked));

	if (waitTimer) clearTimeout(waitTimer);
	const waits = [...rows.values()].map(waitsFor).filter((wait) => wait > 0);
	waitTimer = waits.length > 0 ? setTimeout(rebuild, Math.min(...waits) + 50) : null;
}

const READ_FAILED = T.chatsUnread;

/** Shows paged-in chats whose key opens now; locked hidden chats stay out, as in the chat list. */
async function openLocked(): Promise<void> {
	for (const [id, chat] of lockedFromServer) {
		if (!(await opens(chat))) continue;
		const row = await rowOf(chat);
		if (lockedFromServer.get(id) !== chat) continue;
		lockedFromServer.delete(id);
		fromServer.set(id, row);
	}
}

/** Asks again for the name of paged-in chats that have one but could not show it yet (late key). */
async function nameLate(): Promise<void> {
	for (const [id, row] of fromServer) {
		if (!nameless(row)) continue;
		const again = await rowOf(row.chat);
		if (fromServer.get(id) === row) fromServer.set(id, again);
	}
}

/** Same rule as the chat list: a chat whose key does not open with the normal key is not shown. */
async function opens(chat: Chat): Promise<boolean> {
	if (chat.team_id || !chat.encrypted_chat_key) return true;
	const result = await hiddenChatService.tryDecryptChatKey(chat.encrypted_chat_key);
	return result.chatKey !== null && !result.isHidden;
}

let keyTimer: ReturnType<typeof setTimeout> | null = null;
let keyTries = 0;
function retryLocked(some: boolean): void {
	if (keyTimer) clearTimeout(keyTimer);
	keyTimer = null;
	if (!some || keyTries >= KEY_RETRY_MS.length) return;
	keyTimer = setTimeout(() => void readDb(), KEY_RETRY_MS[keyTries++]);
}

let wordsTimer: ReturnType<typeof setTimeout> | null = null;
let wordsTries = 0;
/** The first message can be stored after its chat, without a word about it. */
function retryWords(rows: Row[]): void {
	if (wordsTimer) clearTimeout(wordsTimer);
	wordsTimer = null;
	const fresh = rows.some((row) => !row.title && !row.firstWords && Date.now() - ms(row.chat.created_at) < FIRST_ANSWER_MS);
	if (!fresh) wordsTries = 0;
	else if (wordsTries < FIRST_WORDS_RETRY_MS.length) wordsTimer = setTimeout(() => void readDb(), FIRST_WORDS_RETRY_MS[wordsTries++]);
}

let reading: Promise<void> | null = null;
let readAgain = false;

/** Reads every stored chat of the current team scope from IndexedDB and decrypts titles. */
function readDb(): Promise<void> {
	if (reading) {
		readAgain = true;
		return reading;
	}
	let mine = run;
	reading = (async () => {
		try {
			do {
				readAgain = false;
				mine = run;
				const team = get(activeTeamId) ?? null;
				/** Another team, another person or no timeline by now: read again, if anybody is there. */
				const stale = () => mine !== run || team !== (get(activeTeamId) ?? null);
				const chats = visitor.here
					? await anonymousChatStorage.getAllChats()
					: [...(await chatDB.getAllChats(undefined, { teamId: team, rootsOnly: true })), ...(await incognitoChats(team))];
				const kept = chats.filter(keep).sort((a, b) => timeOf(b) - timeOf(a));
				if (fromDb.size === 0 && kept.length > FIRST_CARDS) {
					const newest = await Promise.all(kept.slice(0, FIRST_CARDS).map(rowOf));
					if (!stale()) {
						for (const row of newest) fromDb.set(row.chat.chat_id, row);
						rebuild();
					}
				}
				const rows = await inSteps(kept, READ_STEP, (chat) => {
					const before = fromDb.get(chat.chat_id);
					return before && stillGood(before, chat) ? Promise.resolve({ ...before, chat }) : rowOf(chat);
				});
				if (stale()) {
					readAgain = started;
					continue;
				}
				fromDb.clear();
				for (const row of rows) fromDb.set(row.chat.chat_id, row);
				await openLocked();
				await nameLate();
				await forgetAnswered();
				if (stale()) {
					readAgain = started;
					continue;
				}
				rebuild();
				retryWords(rows);
				const known = [...new Map([...fromServer, ...fromDb]).values()];
				const without = known.filter((row) => !row.title && !row.chat.is_incognito);
				void reportNameless(
					without.map((row) => ({ chat: row.chat, hasFirstWords: !!row.firstWords })),
					known.length
				);
				retryLocked(
					lockedFromServer.size > 0 || rows.some(nameless) || chats.some((c) => c.is_hidden_candidate)
				);
			} while (readAgain);
			if (timeline.error === READ_FAILED) timeline.error = null;
		} catch (error) {
			console.error('[timeline] reading chats failed:', error);
			if (mine !== run) return;
			timeline.error = READ_FAILED;
			timeline.ready = true;
		} finally {
			reading = null;
			// It failed for whoever was here before; the one who is here now still has to be read.
			if (started && mine !== run) void readDb();
		}
	})();
	return reading;
}

interface LoadMoreDetail {
	chats?: Chat[];
	has_more?: boolean;
	total_count?: number;
	offset?: number;
	team_id?: string | null;
	error?: string;
}

/**
 * Pages in older chats until ALL chats of the account are reachable by scrolling up.
 * Each call asks the server for the next page that is not on this device yet.
 */
export async function loadOlder(opts: { auto?: boolean } = {}): Promise<void> {
	if (timeline.loadingOlder || timeline.complete) return;
	const online = get(websocketStatus).status === 'connected';
	if (opts.auto && (!online || Date.now() < olderBlockedUntil)) return;
	timeline.loadingOlder = true;
	const offset = serverOffset;
	const during = run;
	try {
		const detail = await new Promise<LoadMoreDetail>((resolve, reject) => {
			if (!online) {
				reject(new Error('this device is not connected'));
				return;
			}
			const timer = setTimeout(() => {
				chatSyncService.removeEventListener('load_more_chats_ready', on);
				reject(new Error('the server did not answer within 10 seconds'));
			}, LOAD_MORE_TIMEOUT_MS);
			function on(event: Event) {
				const d = (event as CustomEvent<LoadMoreDetail>).detail ?? {};
				if (d.offset !== undefined && d.offset !== offset) return;
				if ((d.team_id ?? null) !== (get(activeTeamId) ?? null)) return;
				clearTimeout(timer);
				chatSyncService.removeEventListener('load_more_chats_ready', on);
				resolve(d);
			}
			chatSyncService.addEventListener('load_more_chats_ready', on);
			void chatSyncService.sendLoadMoreChats(offset, SERVER_PAGE_SIZE);
		});
		if (detail.error) throw new Error(detail.error);
		for (const chat of (detail.chats ?? []).filter(keep)) {
			if (fromDb.has(chat.chat_id)) continue;
			const row = (await opens(chat)) ? await rowOf(chat) : null;
			if (during !== run) return;
			if (row) fromServer.set(chat.chat_id, row);
			else lockedFromServer.set(chat.chat_id, chat);
		}
		serverOffset = offset + Math.max(detail.chats?.length ?? 0, SERVER_PAGE_SIZE);
		serverHasMore = detail.has_more === true;
		if (typeof detail.total_count === 'number') scopeTotal = detail.total_count;
		if (lockedFromServer.size > 0) retryLocked(true);
		olderBlockedUntil = 0;
		timeline.error = null;
	} catch (error) {
		if (during !== run) return;
		console.error('[timeline] loading older chats failed:', error);
		timeline.error = T.olderFailed;
		olderBlockedUntil = Date.now() + OLDER_RETRY_MS;
	} finally {
		timeline.loadingOlder = false;
		rebuild();
	}
}

let otherCards: () => TimelineCard[] = () => [];
/** Cards that are no chats of their own (Next, For you) are found by their id as well. */
export function findCardsAlsoIn(cards: () => TimelineCard[]): void {
	otherCards = cards;
}

export function cardById(id: string): TimelineCard | undefined {
	return timeline.all.find((c) => c.id === id) ?? otherCards().find((c) => c.id === id);
}

const SYNC_EVENTS = [
	'syncComplete',
	'chatUpdated',
	'chatDeleted',
	'phase_1_last_chat_ready',
	'phase_2_last_20_chats_ready',
	'phase_3_last_100_chats_ready',
	'metadata_chats_ready',
	'phasedSyncComplete',
	'cachePrimed'
];
const WINDOW_EVENTS = ['localChatListChanged', 'anonymousChatsUpdated', ...INCOGNITO_EVENTS, 'chatHidden', 'chatUnhidden', 'hiddenChatsLocked', CHAT_METADATA_KEY_READY_EVENT];

let debounce: ReturnType<typeof setTimeout> | null = null;
function soon(): void {
	if (debounce) clearTimeout(debounce);
	debounce = setTimeout(() => {
		debounce = null;
		void readDb();
	}, 120);
}

/** Loads the projects again and puts every card back into its project. */
export async function reloadProjects(): Promise<void> {
	await loadProjects(true);
	rebuild();
}

/** Resolves as soon as this device is connected. */
function connected(): Promise<void> {
	return new Promise((resolve) => {
		const stop = websocketStatus.subscribe(({ status }) => {
			if (status !== 'connected') return;
			resolve();
			// The first call comes before `stop` is there.
			queueMicrotask(() => stop());
		});
	});
}

/** Loads the projects. A failure is only shown when a second try, with a connection, fails too. */
async function loadProjectsCalmly(force: boolean): Promise<void> {
	const loaded = await loadProjects(force, false);
	rebuild();
	if (loaded) return;
	await connected();
	await new Promise((resolve) => setTimeout(resolve, PROJECTS_RETRY_MS));
	if (started) await reloadProjects();
}

/** Everything of the account that is held in memory goes: names, cards, projects. Call after stopping. */
export function forgetTimeline(): void {
	for (const known of [fromDb, fromServer, lockedFromServer, renamed]) known.clear();
	hasRun.clear();
	running = new Set();
	ranBefore = new Set();
	serverOffset = SERVER_PAGE_START;
	serverHasMore = true;
	scopeTotal = null;
	firstSyncDone = false;
	totalAsked = false;
	if (debounce) clearTimeout(debounce);
	debounce = null;
	forgetProjects();
	timeline.sections = { past: [], running: [], next: [], forYou: [] };
	timeline.all = [];
	timeline.total = null;
	timeline.error = null;
	timeline.unread = new Set();
	timeline.unnamed = new Set();
	timeline.fresh = null;
	timeline.complete = false;
	timeline.ready = false;
}

/** Starts reading after sign-in; returns a stop function. Safe to call once per mount. */
export function startTimeline(): () => void {
	if (started) return () => {};
	started = true;
	const mine = ++run;
	const offRunning = runningChatIds.subscribe((ids) => {
		running = new Set(ids);
		for (const id of ids) hasRun.add(id);
		watchWorking(ids);
		rebuild();
	});
	const offUnsent = onUnsentChange(rebuild);
	const offMovingOn = watchMovingOn();
	const offTeam = activeTeamId.subscribe(() => {
		fromDb.clear();
		fromServer.clear();
		lockedFromServer.clear();
		serverOffset = SERVER_PAGE_START;
		serverHasMore = true;
		scopeTotal = null;
		soon();
	});
	let knownTotal: number | undefined;
	const offProfile = userProfile.subscribe((p) => {
		if (p.total_chat_count === knownTotal) return;
		knownTotal = p.total_chat_count;
		rebuild();
	});
	const firstSync = () => {
		if (firstSyncDone) return;
		firstSyncDone = true;
		void readDb().then(askTotal);
	};
	const askTotal = async () => {
		if (mine !== run || timeline.ready) return;
		await Promise.race([loadOlder({ auto: true }), new Promise((resolve) => setTimeout(resolve, TOTAL_MAX_MS))]);
		if (mine !== run) return;
		totalAsked = true;
		rebuild();
	};
	const guest = visitor.here;
	/** Nothing is on its way from a server: what is on this device is everything. */
	const firstRead = () => {
		if (mine !== run) return;
		firstSyncDone = true;
		rebuild();
	};
	const offSync = phasedSyncState.subscribe((s) => !guest && s.initialSyncCompleted && firstSync());
	const firstSyncTimer = setTimeout(firstSync, FIRST_SYNC_MAX_MS);
	const onSync = () => {
		keyTries = 0;
		soon();
	};
	const onProjects = () => void loadProjectsCalmly(true);
	const onDeleted = (event: Event) => {
		const id = (event as CustomEvent<{ chat_id?: string }>).detail?.chat_id;
		if (!id) return;
		fromServer.delete(id);
		lockedFromServer.delete(id);
	};
	chatSyncService.addEventListener('chatDeleted', onDeleted);
	chatSyncService.addEventListener('phasedSyncComplete', firstSync);
	for (const e of SYNC_EVENTS) chatSyncService.addEventListener(e, onSync);
	for (const e of WINDOW_EVENTS) window.addEventListener(e, soon);
	window.addEventListener(PROJECTS_CHANGED_EVENT, onProjects);
	if (guest) void readDb().then(firstRead);
	else {
		void loadProjectsCalmly(false);
		void readDb();
	}
	return () => {
		started = false;
		run++;
		offRunning();
		watchWorking(new Set());
		offUnsent();
		offMovingOn();
		offTeam();
		offProfile();
		offSync();
		clearTimeout(firstSyncTimer);
		if (keyTimer) clearTimeout(keyTimer);
		if (waitTimer) clearTimeout(waitTimer);
		if (wordsTimer) clearTimeout(wordsTimer);
		chatSyncService.removeEventListener('chatDeleted', onDeleted);
		chatSyncService.removeEventListener('phasedSyncComplete', firstSync);
		for (const e of SYNC_EVENTS) chatSyncService.removeEventListener(e, onSync);
		for (const e of WINDOW_EVENTS) window.removeEventListener(e, soon);
		window.removeEventListener(PROJECTS_CHANGED_EVENT, onProjects);
		if (!guest) return;
		// Whoever signs in now starts with their own chats.
		fromDb.clear();
		firstSyncDone = false;
		totalAsked = false;
		Object.assign(timeline, { ready: false, all: [], sections: { past: [], running: [], next: [], forYou: [] }, total: null, complete: false, fresh: null });
	};
}
