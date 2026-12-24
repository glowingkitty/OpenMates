/**
 * Timeline cards from the signed-in account's REAL chats (contract: data/cards.svelte.ts).
 *
 * Source chain, same as the existing chat list (components/chats/Chats.svelte):
 * 1. IndexedDB through `chatDB.getAllChats` (phased sync writes up to the first ~1000 chats'
 *    metadata there; re-read after every sync phase and local change).
 * 2. Older chats the server holds beyond that come from `chatSyncService.sendLoadMoreChats`
 *    -> `load_more_chats_ready`; those exist in memory only, so they are kept here.
 * Titles are decrypted on this device with the chat key (`chatMetadataCache`). State is
 * "running" while the chat is processing (`runningChatIds`), else "done"; "needs you" only
 * from a real stored question (none before the card-details back end). Nothing is invented.
 */
import { get } from 'svelte/store';
import { chatDB, chatSyncService, userProfile, websocketStatus, phasedSyncState, type Chat } from '@repo/ui';
import { isLegalChat, isPublicChat } from '@repo/ui/demo_chats';
import { activeTeamId } from '@openmates/ui/src/stores/teamStore';
import { runningChatIds } from '@openmates/ui/src/stores/chatActivityStore';
import { chatMetadataCache, CHAT_METADATA_KEY_READY_EVENT } from '@openmates/ui/src/services/chatMetadataCache';
import { hiddenChatService } from '@openmates/ui/src/services/hiddenChatService';
import { PROJECTS_CHANGED_EVENT } from '@openmates/ui/src/services/projectBrowserEvents';
import { pickNow, type TimelineCard, type TimelineSections } from '../core/types';
import { nav } from '../core/nav.svelte';
import { projectOfChat, loadProjects } from './projectList.svelte';
import { dayKeyOf, dayLabel } from './days';

/** Chats the server pages through `load_more_chats` start after the first window it syncs. */
const SERVER_PAGE_START = 100;
const SERVER_PAGE_SIZE = 20;
const LOAD_MORE_TIMEOUT_MS = 10_000;
/** After a failed page the automatic paging waits this long; the button works at once. */
const OLDER_RETRY_MS = 15_000;
/** An empty device shows "Loading" until the first sync is through, at most this long. */
const FIRST_SYNC_MAX_MS = 12_000;
/** Chats whose key does not open yet are tried again after these waits (then on every sync event). */
const KEY_RETRY_MS = [800, 2_000, 5_000, 12_000, 30_000];

/** `$state.raw` lists: they are replaced as a whole, so 1000 cards need no deep proxies. */
class TimelineState {
	ready = $state(false);
	sections = $state.raw<TimelineSections>({ past: [], running: [], next: [], forYou: [] });
	all = $state.raw<TimelineCard[]>([]);
	total = $state<number | null>(null);
	loadingOlder = $state(false);
	error = $state<string | null>(null);
	/** Every chat of the account is known on this device (nothing left to page in). */
	complete = $state(false);
}
export const timeline = new TimelineState();

interface Row {
	chat: Chat;
	title: string | null;
	icon?: string;
	category?: string;
}

const fromDb = new Map<string, Row>();
const fromServer = new Map<string, Row>();
/** Paged-in chats whose key does not open yet (still loading, or a locked hidden chat). */
const lockedFromServer = new Map<string, Chat>();
let running = new Set<string>();
let serverOffset = SERVER_PAGE_START;
let serverHasMore = true;
let scopeTotal: number | null = null;
let olderBlockedUntil = 0;
let firstSyncDone = false;
let started = false;

const ms = (t: number | undefined | null): number => (!t ? 0 : t < 1e12 ? t * 1000 : t);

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

/**
 * The first read of a chat opens its key, and a key that has just opened retires the reads in
 * progress (`retryAfterKeyReady`), so that read answers null. The second one has the key.
 */
async function rowOf(chat: Chat): Promise<Row> {
	const meta =
		(await chatMetadataCache.getDecryptedMetadata(chat)) ?? (await chatMetadataCache.getDecryptedMetadata(chat));
	return {
		chat,
		title: chat.title?.trim() || meta?.title?.trim() || null,
		icon: meta?.icon ?? undefined,
		category: meta?.category ?? undefined
	};
}

/** Icon and category of the chat itself, for cards of chats that are in no project. */
export function chatLook(id: string): { icon?: string; category?: string } | undefined {
	const row = fromDb.get(id) ?? fromServer.get(id);
	return row && (row.icon || row.category) ? { icon: row.icon, category: row.category } : undefined;
}

function toCard(row: Row): TimelineCard {
	const { chat } = row;
	const project = projectOfChat(chat.chat_id);
	const isRunning = running.has(chat.chat_id);
	return {
		id: chat.chat_id,
		source: 'chat',
		state: isRunning ? 'running' : 'done',
		title: row.title ?? 'Untitled chat',
		project,
		chatId: chat.chat_id,
		time: ms(chat.last_edited_overall_timestamp) || ms(chat.updated_at) || ms(chat.created_at)
	};
}

/**
 * Puts cards (newest first or any order) into the timeline sections: done cards by day (oldest
 * day first, oldest card first), exactly one large card under Now (`pickNow`), the other live
 * cards as Running (needs-you last). Next and For you have no real source yet and stay empty.
 */
export function sectionsOf(cards: TimelineCard[]): TimelineSections {
	const live = cards.filter((c) => c.state === 'running' || c.state === 'needs_you');
	const now = pickNow(live, nav.freshCardId ?? undefined);
	const days = new Map<string, TimelineCard[]>();
	for (const c of cards) {
		if (c.state !== 'done') continue;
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
	const running = live
		.filter((c) => c !== now)
		.sort((a, b) => Number(a.state === 'needs_you') - Number(b.state === 'needs_you') || a.time - b.time);
	return { past, running, now, next: [], forYou: [] };
}

/** Rebuilds `all` and `sections` from what is known. Cheap: no I/O. */
function rebuild(): void {
	const rows = new Map<string, Row>(fromServer);
	for (const [id, row] of fromDb) rows.set(id, row);
	const cards = [...rows.values()].map(toCard).sort((a, b) => b.time - a.time);
	timeline.all = cards;
	timeline.sections = sectionsOf(cards);

	const account = get(activeTeamId) ? undefined : get(userProfile).total_chat_count;
	timeline.total = scopeTotal ?? (typeof account === 'number' ? account : null);
	// Only the server's own paging decides that nothing is left; card counts can include local drafts.
	timeline.complete = !serverHasMore || (timeline.total !== null && timeline.total <= serverOffset);
	timeline.ready ||= cards.length > 0 || firstSyncDone;
}

const READ_FAILED = 'Chats could not be read on this device';

/** Shows paged-in chats whose key opens now; locked hidden chats stay out, as in the chat list. */
async function openLocked(): Promise<void> {
	for (const [id, chat] of lockedFromServer) {
		if (await opens(chat)) {
			lockedFromServer.delete(id);
			fromServer.set(id, await rowOf(chat));
		}
	}
}

/** Asks again for the name of paged-in chats that have one but could not show it yet (late key). */
async function nameLate(): Promise<void> {
	for (const [id, row] of fromServer) {
		if (!row.title && row.chat.encrypted_title) fromServer.set(id, await rowOf(row.chat));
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

let reading: Promise<void> | null = null;
let readAgain = false;

/** Reads every stored chat of the current team scope from IndexedDB and decrypts titles. */
function readDb(): Promise<void> {
	if (reading) {
		readAgain = true;
		return reading;
	}
	reading = (async () => {
		try {
			do {
				readAgain = false;
				const team = get(activeTeamId) ?? null;
				const chats = await chatDB.getAllChats(undefined, { teamId: team, rootsOnly: true });
				const kept = chats.filter(keep);
				const rows = await Promise.all(kept.map(rowOf));
				if (team !== (get(activeTeamId) ?? null)) {
					readAgain = true;
					continue;
				}
				fromDb.clear();
				for (const row of rows) fromDb.set(row.chat.chat_id, row);
				await openLocked();
				await nameLate();
				rebuild();
				retryLocked(lockedFromServer.size > 0 || chats.some((c) => c.is_hidden_candidate));
			} while (readAgain);
			if (timeline.error?.startsWith(READ_FAILED)) timeline.error = null;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error('[timeline] reading chats failed:', error);
			timeline.error = `${READ_FAILED}: ${message}`;
			timeline.ready = true;
		} finally {
			reading = null;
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
			if (await opens(chat)) fromServer.set(chat.chat_id, await rowOf(chat));
			else lockedFromServer.set(chat.chat_id, chat);
		}
		serverOffset = offset + Math.max(detail.chats?.length ?? 0, SERVER_PAGE_SIZE);
		serverHasMore = detail.has_more === true;
		if (typeof detail.total_count === 'number') scopeTotal = detail.total_count;
		if (lockedFromServer.size > 0) retryLocked(true);
		olderBlockedUntil = 0;
		timeline.error = null;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error('[timeline] loading older chats failed:', error);
		timeline.error = `Older chats could not be loaded: ${message}`;
		olderBlockedUntil = Date.now() + OLDER_RETRY_MS;
	} finally {
		timeline.loadingOlder = false;
		rebuild();
	}
}

export function cardById(id: string): TimelineCard | undefined {
	return timeline.all.find((c) => c.id === id);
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
const WINDOW_EVENTS = ['localChatListChanged', 'chatHidden', 'chatUnhidden', 'hiddenChatsLocked', CHAT_METADATA_KEY_READY_EVENT];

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

/** Starts reading after sign-in; returns a stop function. Safe to call once per mount. */
export function startTimeline(): () => void {
	if (started) return () => {};
	started = true;
	const offRunning = runningChatIds.subscribe((ids) => {
		running = new Set(ids);
		rebuild();
	});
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
		void readDb();
	};
	const offSync = phasedSyncState.subscribe((s) => s.initialSyncCompleted && firstSync());
	const firstSyncTimer = setTimeout(firstSync, FIRST_SYNC_MAX_MS);
	const onSync = () => {
		keyTries = 0;
		soon();
	};
	const onProjects = () => void reloadProjects();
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
	void loadProjects().then(rebuild);
	void readDb();
	return () => {
		started = false;
		offRunning();
		offTeam();
		offProfile();
		offSync();
		clearTimeout(firstSyncTimer);
		if (keyTimer) clearTimeout(keyTimer);
		chatSyncService.removeEventListener('chatDeleted', onDeleted);
		chatSyncService.removeEventListener('phasedSyncComplete', firstSync);
		for (const e of SYNC_EVENTS) chatSyncService.removeEventListener(e, onSync);
		for (const e of WINDOW_EVENTS) window.removeEventListener(e, soon);
		window.removeEventListener(PROJECTS_CHANGED_EVENT, onProjects);
	};
}
