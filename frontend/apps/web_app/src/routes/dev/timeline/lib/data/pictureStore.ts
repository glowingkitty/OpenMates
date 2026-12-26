/**
 * The finished small pictures of the cards, kept on this device so that each is made once. An
 * entry is a few words set as a picture, or which embed a real visual comes from, for the last seen
 * ones with a small redrawn copy (cardPhoto.ts), never the visual itself. It is encrypted with the
 * account's master key through the app's own helpers and belongs to one version of its chat. At
 * most `MAX_ENTRIES`, of them `MAX_PHOTOS` with a copy; the ones not seen for longest go.
 *
 * Everything is thrown away when the account signs out, the workspace changes or a page starts
 * without a key or with another account's. What cannot be decrypted is dropped and made again.
 * Only a person's own ordinary chats are kept (`mayKeep`); a chat's entry goes with the chat, a
 * copy also with its photo.
 */
import type { Chat } from '@repo/ui';
import { chatSyncService } from '@openmates/ui/src/services/chatSyncService';
import { decryptWithMasterKey, encryptWithMasterKey, getKeyFromStorage } from '@openmates/ui/src/services/cryptoService';
import { chatDB } from '@openmates/ui/src/services/db';
import { getWorkspaceCacheEpoch } from '@openmates/ui/src/services/workspaceCacheLifecycle';
import { phasedSyncState } from '@openmates/ui/src/stores/phasedSyncStateStore';
import type { DrawnPicture, ResultKind } from '../core/types';
import { onAccountChange } from './accountScope';
import { answerGone } from './answerGone';
import { MAX_COPY, photoThere } from './cardPhoto';
import { forgetSent } from './sentAnswers';

const DB_NAME = 'timeline_card_pictures';
const STORE = 'pictures';
export const MAX_ENTRIES = 400;
/** Entries with a copy of a photo: about what the first screen and its neighbours show. */
export const MAX_PHOTOS = 24;
/** A picture is a few words, its copy aside; anything larger is no picture of a card. */
const MAX_CHARS = 12000;
/** Raised when the way pictures are made changes; older entries are then made again. */
const FORMAT = 14;
/**
 * Raised when the way a card shows the mere words of an answer changes: only such cards are made
 * again then. 2: a number, steps and a yes or no are drawn, before the answer is shown as a message.
 * 3: the forecast of one day is drawn like the day itself.
 */
const WORDS_RULE = 3;
/** Entries decrypted at once when a page starts: about what one screen and its neighbours show. */
const AT_ONCE = 24;

/** A drawn picture, a real visual's embed, or the person's first message while the chat has neither. */
export type KeptPicture = (
	| { drawn: Omit<DrawnPicture, 'tint'> }
	| { real: { embedId: string; kind: ResultKind; source?: string; copy?: string } }
	| { message: string }
) & {
	/** The person's own message is the last one: this version of the chat has no answer. */
	unanswered?: boolean;
	/** An app was made, but its picture is not here yet; one may come without a new message. */
	awaits?: boolean;
	/** The last answer failed: the chat is neither answered nor waiting for the person. */
	failed?: boolean;
	/** The answer this picture was asked for (newAnswerPicture.ts); it goes when that answer goes. */
	answer?: string;
	/** When that answer was written, in seconds. */
	answerAt?: number;
	/** Seed of the chat's colour, decided when its first picture was made. */
	tint?: string;
};

interface Row {
	id: string;
	version: string;
	/** Last time it was shown, in ms. */
	used: number;
	/** The encrypted picture. */
	data: string;
	/** It holds a copy of a photo. */
	photo?: true;
	/** It was asked for one answer. */
	asked?: true;
	/** The `WORDS_RULE` it was made by. */
	words?: number;
}

let opening: Promise<IDBDatabase> | null = null;

const done = <T>(request: IDBRequest<T>): Promise<T> =>
	new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

function open(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('used', 'used');
		};
		request.onsuccess = () => {
			// Another page may need to delete or change the store; then this one opens it again.
			request.result.onversionchange = () => {
				request.result.close();
				opening = null;
			};
			resolve(request.result);
		};
		request.onerror = () => {
			opening = null;
			reject(request.error);
		};
	});
	return opening;
}

const store = async (mode: IDBTransactionMode): Promise<IDBObjectStore> =>
	(await open()).transaction(STORE, mode).objectStore(STORE);

/** How often the entry of a chat was removed on this page; a save that began before may not bring it back. */
const removed = new Map<string, number>();

/** A hidden, temporary, shared or team chat, and one this device does not know, leaves nothing here. */
export const mayKeep = (chat: Chat | null | undefined): boolean =>
	!!chat && !chat.team_id && !chat.is_hidden && !chat.is_hidden_candidate && !chat.is_incognito && !chat.is_shared_by_others;

/**
 * A finished answer no longer shows its question, nor a list of its points on paper (owner's rule for
 * cards, 26 Dec). What was kept so before is made again, and so are words shown by an older rule.
 */
const isOutdated = (picture: KeptPicture, row: Row): boolean =>
	'message' in picture
		? !picture.unanswered && !picture.failed
		: 'drawn' in picture &&
			((!!picture.drawn.titled && picture.drawn.layout !== 'steps') || ((!!picture.drawn.titled || picture.drawn.layout === 'answer' || picture.drawn.layout === 'events') && row.words !== WORDS_RULE));

const versionOf = (version: number): string => `${FORMAT}:${version}`;

/** What is kept of a chat; `current` when the picture was made for exactly this version of it. */
export async function keptPicture(chatId: string, version: number): Promise<{ picture: KeptPicture; current: boolean } | undefined> {
	const epoch = getWorkspaceCacheEpoch();
	const before = removed.get(chatId);
	const row = (await done((await store('readonly')).get(chatId))) as Row | undefined;
	// Made another way than today: made again.
	if (!row?.version.startsWith(`${FORMAT}:`)) return undefined;
	const plain = await decryptWithMasterKey(row.data);
	const rows = await store('readwrite');
	// The account signed out or the chat was removed meanwhile: its entry is not written again.
	if (epoch !== getWorkspaceCacheEpoch() || before !== removed.get(chatId)) return undefined;
	if (!plain) {
		rows.delete(chatId);
		return undefined;
	}
	const picture = JSON.parse(plain) as KeptPicture;
	if (isOutdated(picture, row)) {
		rows.delete(chatId);
		return undefined;
	}
	rows.put({ ...row, used: Date.now() });
	return { picture, current: row.version === versionOf(version) };
}

/**
 * Hands over every kept picture of this account at the start of a page, the last seen ones first,
 * so that a card can have its picture from its first moment on. Reads only this device; stops when
 * the account changes. Whether a picture is still of the chat's newest version is checked later.
 */
export async function eachKept(show: (chatId: string, picture: KeptPicture) => void): Promise<void> {
	const epoch = getWorkspaceCacheEpoch();
	const rows = ((await done((await store('readonly')).index('used').getAll())) as Row[])
		.filter((row) => row.version.startsWith(`${FORMAT}:`))
		.reverse();
	for (let at = 0; at < rows.length; at += AT_ONCE) {
		const some = rows.slice(at, at + AT_ONCE);
		const plain = await Promise.all(some.map((row) => decryptWithMasterKey(row.data)));
		if (epoch !== getWorkspaceCacheEpoch()) return;
		plain.forEach((text, i) => {
			const picture = text ? (JSON.parse(text) as KeptPicture) : undefined;
			if (picture && !isOutdated(picture, some[i])) show(some[i].id, picture);
		});
	}
}

/** Changes what is kept of a chat; its version stays. Nothing happens when it went or was made anew meanwhile. */
async function change(chatId: string, alter: (picture: KeptPicture) => KeptPicture | undefined): Promise<void> {
	const epoch = getWorkspaceCacheEpoch();
	const before = removed.get(chatId);
	const row = (await done((await store('readonly')).get(chatId))) as Row | undefined;
	const plain = row && (await decryptWithMasterKey(row.data));
	const version = Number(row?.version.split(':')[1]);
	if (!plain || row?.version !== versionOf(version)) return;
	const next = alter(JSON.parse(plain) as KeptPicture);
	if (!next || epoch !== getWorkspaceCacheEpoch() || before !== removed.get(chatId)) return;
	await keepPicture(chatId, version, next, row.data);
}

/** Gives a kept picture another colour, for the next visit. */
export const keepTint = (chatId: string, tint: string): Promise<void> => change(chatId, (picture) => ({ ...picture, tint }));

/** Adds the small copy of a photo to what is kept, when the chat still shows that photo. */
export const keepPhoto = (chatId: string, embedId: string, photo: { copy: string; source?: string }): Promise<void> =>
	change(chatId, (picture) => ('real' in picture && picture.real.embedId === embedId ? { ...picture, real: { ...picture.real, ...photo } } : undefined));

/**
 * Keeps the finished picture; nothing is written without the account's key or for a chat that may
 * not be kept. With `instead` only while exactly that entry is still there.
 */
export async function keepPicture(chatId: string, version: number, picture: KeptPicture, instead?: string): Promise<void> {
	const epoch = getWorkspaceCacheEpoch();
	const before = removed.get(chatId);
	const plain = JSON.stringify(picture);
	const copy = ('real' in picture && picture.real.copy) || '';
	if (copy.length > MAX_COPY || plain.length - copy.length > MAX_CHARS || !mayKeep(await chatDB.getChat(chatId))) return;
	const data = await encryptWithMasterKey(plain);
	if (!data) return;
	const rows = await store('readwrite');
	// The account signed out or the chat was removed while this was encrypted: nothing of it may stay.
	const gone = (): boolean => epoch !== getWorkspaceCacheEpoch() || before !== removed.get(chatId);
	if (gone()) return;
	if (instead && ((await done(rows.get(chatId))) as Row | undefined)?.data !== instead) return;
	if (gone()) return;
	rows.put({ id: chatId, version: versionOf(version), used: Date.now(), data, words: WORDS_RULE, ...(copy ? { photo: true as const } : {}), ...(picture.answer ? { asked: true as const } : {}) } satisfies Row);
	if (copy) {
		const photos = ((await done(rows.index('used').getAll())) as Row[]).filter((row) => row.photo);
		for (const { id } of photos.slice(0, Math.max(0, photos.length - MAX_PHOTOS))) rows.delete(id);
	}
	const surplus = (await done(rows.count())) - MAX_ENTRIES;
	if (surplus <= 0) return;
	for (const key of await done(rows.index('used').getAllKeys(null, surplus))) rows.delete(key);
}

/** The chat was deleted or hidden: what is kept of it goes, also when it is being saved right now. */
export async function forgetPicture(chatId: string): Promise<void> {
	removed.set(chatId, (removed.get(chatId) ?? 0) + 1);
	await done((await store('readwrite')).delete(chatId));
}

/** Removes what is kept of chats that were deleted or hidden elsewhere, or while no timeline was open. */
export async function forgetGone(): Promise<void> {
	const epoch = getWorkspaceCacheEpoch();
	// Without the key every chat looks like a locked one.
	if (!(await getKeyFromStorage())) return;
	for (const id of (await done((await store('readonly')).getAllKeys())) as string[]) {
		const chat = await chatDB.getChat(id);
		if (epoch !== getWorkspaceCacheEpoch()) return;
		if (!mayKeep(chat)) await forgetPicture(id);
	}
}

type PhotoGone = (chatId: string) => void;
const photoGone = new Set<PhotoGone>();
/** Calls back when a photo, or a message that may have held it, was deleted. */
export const onPhotoGone = (run: PhotoGone): void => void photoGone.add(run);

/** A photo was deleted: its copy goes with the whole entry, and the chat is looked at again. */
async function forgetPhoto(chatId: string): Promise<void> {
	await forgetPicture(chatId);
	for (const run of photoGone) run(chatId);
}

/** Devices that were off are not told about a deleted photo, so every kept copy is asked for, one after the other. */
export async function forgetGonePhotos(): Promise<void> {
	const epoch = getWorkspaceCacheEpoch();
	const photos = ((await done((await store('readonly')).index('used').getAll())) as Row[]).filter((row) => row.photo);
	for (const row of photos.reverse()) {
		const plain = await decryptWithMasterKey(row.data);
		if (epoch !== getWorkspaceCacheEpoch()) return;
		const picture = plain ? (JSON.parse(plain) as KeptPicture) : undefined;
		if (!picture || !('real' in picture)) continue;
		const there = await photoThere(row.id, picture.real.embedId);
		if (epoch !== getWorkspaceCacheEpoch()) return;
		if (there === false) await forgetPhoto(row.id);
	}
}

/** Removes the pictures of answers that were deleted while no timeline was open; one that is only missing here keeps its picture. */
export async function forgetGoneAnswers(): Promise<void> {
	const epoch = getWorkspaceCacheEpoch();
	const rows = ((await done((await store('readonly')).index('used').getAll())) as Row[]).filter((row) => row.asked);
	for (const row of rows) {
		const plain = await decryptWithMasterKey(row.data);
		const gone = !!plain && (await answerGone(row.id, JSON.parse(plain) as KeptPicture));
		if (epoch !== getWorkspaceCacheEpoch()) return;
		// The chat is looked at again, as after a deleted photo.
		if (gone) await forgetPhoto(row.id);
	}
}

export async function forgetPictures(): Promise<void> {
	forgetSent();
	await done((await store('readwrite')).clear());
}

/** Every page load learns anew whose page it is: what this account kept stays, another account's goes. */
async function forgetOthers(): Promise<void> {
	const [row] = (await done((await store('readonly')).getAll(null, 1))) as Row[];
	if (row && !(await decryptWithMasterKey(row.data))) await forgetPictures();
}

onAccountChange(
	() => {
		forgetPictures().catch((error) => console.warn('[timeline] The kept card pictures could not be removed', error));
	},
	() => {
		forgetOthers().catch((error) => console.warn('[timeline] The kept card pictures could not be checked', error));
	}
);

/** The account signed out on a page that never showed the timeline: what it left goes now. */
async function forgetWithoutKey(): Promise<void> {
	if (!(await getKeyFromStorage())) await forgetPictures();
}
/** A chat left the list of the person's own ordinary chats. */
function chatLeft(event: Event): void {
	const id = (event as CustomEvent<{ chat_id?: string }>).detail?.chat_id;
	if (id) forgetPicture(id).catch((error) => console.warn('[timeline] The kept picture of a chat could not be removed', error));
}

/** Any message may be the one that held the photo; if it was not, the photo is found again. */
function messageLeft(event: Event): void {
	const id = (event as CustomEvent<{ chatId?: string }>).detail?.chatId;
	if (id) forgetPhoto(id).catch((error) => console.warn('[timeline] The kept picture of a chat could not be removed', error));
}

if (typeof indexedDB !== 'undefined') {
	chatSyncService.addEventListener('messageDeleted', messageLeft);
	chatSyncService.addEventListener('chatDeleted', chatLeft);
	window.addEventListener('chatHidden', chatLeft);
	// Once the first sync is through, this device knows which chats are left.
	let synced = false;
	phasedSyncState.subscribe((state) => {
		if (state.initialSyncCompleted && !synced) {
			forgetGone().then(forgetGoneAnswers).then(forgetGonePhotos).catch((error) => console.warn('[timeline] The kept card pictures could not be checked', error));
		}
		synced = state.initialSyncCompleted;
	});
	forgetWithoutKey().catch((error) => console.warn('[timeline] The kept card pictures could not be checked', error));
}
