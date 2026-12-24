/**
 * The finished small pictures of the cards, kept on this device so that each is made once. An
 * entry is a few words set as a picture, or which embed a real visual comes from; never the
 * visual itself. It is encrypted with the account's master key through the app's own helpers and
 * belongs to one version of its chat. At most `MAX_ENTRIES`; the ones not seen for longest go.
 *
 * Everything is thrown away when the account signs out, the workspace changes or a page starts
 * without a key or with another account's. What cannot be decrypted is dropped and made again.
 */
import { decryptWithMasterKey, encryptWithMasterKey, getKeyFromStorage } from '@openmates/ui/src/services/cryptoService';
import { getWorkspaceCacheEpoch } from '@openmates/ui/src/services/workspaceCacheLifecycle';
import type { DrawnPicture, ResultKind } from '../core/types';
import { onAccountChange } from './accountScope';

const DB_NAME = 'timeline_card_pictures';
const STORE = 'pictures';
export const MAX_ENTRIES = 400;
/** A picture is a few words; anything larger is no picture of a card. */
const MAX_CHARS = 6000;
/** Raised when the way pictures are made changes; older entries are then made again. */
const FORMAT = 4;

/** A drawn picture, a real visual's embed, or the person's first message while the chat has neither. */
export type KeptPicture = (
	| { drawn: Omit<DrawnPicture, 'tint'> }
	| { real: { embedId: string; kind: ResultKind } }
	| { message: string }
) & {
	/** The person's own message is the last one: this version of the chat has no answer. */
	unanswered?: boolean;
	/** The last answer failed: the chat is neither answered nor waiting for the person. */
	failed?: boolean;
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

const versionOf = (version: number): string => `${FORMAT}:${version}`;

/** What is kept of a chat; `current` when the picture was made for exactly this version of it. */
export async function keptPicture(chatId: string, version: number): Promise<{ picture: KeptPicture; current: boolean } | undefined> {
	const epoch = getWorkspaceCacheEpoch();
	const row = (await done((await store('readonly')).get(chatId))) as Row | undefined;
	// Made another way than today: made again.
	if (!row?.version.startsWith(`${FORMAT}:`)) return undefined;
	const plain = await decryptWithMasterKey(row.data);
	if (epoch !== getWorkspaceCacheEpoch()) return undefined;
	const rows = await store('readwrite');
	if (!plain) {
		rows.delete(chatId);
		return undefined;
	}
	rows.put({ ...row, used: Date.now() });
	return { picture: JSON.parse(plain) as KeptPicture, current: row.version === versionOf(version) };
}

/** Gives a kept picture another colour, for the next visit. Its version of the chat stays. */
export async function keepTint(chatId: string, tint: string): Promise<void> {
	const row = (await done((await store('readonly')).get(chatId))) as Row | undefined;
	const plain = row && (await decryptWithMasterKey(row.data));
	const version = Number(row?.version.split(':')[1]);
	if (!plain || row?.version !== versionOf(version)) return;
	await keepPicture(chatId, version, { ...(JSON.parse(plain) as KeptPicture), tint });
}

/** Keeps the finished picture; nothing is written without the account's key. */
export async function keepPicture(chatId: string, version: number, picture: KeptPicture): Promise<void> {
	const epoch = getWorkspaceCacheEpoch();
	const plain = JSON.stringify(picture);
	if (plain.length > MAX_CHARS) return;
	const data = await encryptWithMasterKey(plain);
	if (!data) return;
	const rows = await store('readwrite');
	// The account signed out while this was encrypted: nothing of it may stay.
	if (epoch !== getWorkspaceCacheEpoch()) return;
	rows.put({ id: chatId, version: versionOf(version), used: Date.now(), data } satisfies Row);
	const surplus = (await done(rows.count())) - MAX_ENTRIES;
	if (surplus <= 0) return;
	for (const key of await done(rows.index('used').getAllKeys(null, surplus))) rows.delete(key);
}

export async function forgetPictures(): Promise<void> {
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
if (typeof indexedDB !== 'undefined') {
	forgetWithoutKey().catch((error) => console.warn('[timeline] The kept card pictures could not be checked', error));
}
