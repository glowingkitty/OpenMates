/**
 * The link of a shared chat or a shared result. Made with the app's own functions: the key is
 * wrapped on this device and stays in the part of the address that no server receives.
 * A link made here stores nothing readable: title, summary and pictures of the chat are sent
 * empty, so messengers show the general picture (owner, 26 Dec 2026). Whether something is shared
 * is only said once the server confirmed it; an update is never left waiting to be sent later.
 */
import { get } from 'svelte/store';
import { authStore, chatDB, type Chat } from '@repo/ui';
import { getApiEndpoint } from '@openmates/ui/src/config/api';
import { isPublicChat } from '@openmates/ui/src/demo_chats/convertToChat';
import { uint8ArrayToBase64 } from '@openmates/ui/src/services/cryptoService';
import { canShareChat } from '@openmates/ui/src/services/chatSharing';
import { generateEmbedShareKeyBlob } from '@openmates/ui/src/services/embedShareEncryption';
import { chatKeyManager } from '@openmates/ui/src/services/encryption/ChatKeyManager';
import { decryptWithChatKey, encryptWithChatKey } from '@openmates/ui/src/services/encryption/MessageEncryptor';
import { generateShareKeyBlob, type ShareDuration } from '@openmates/ui/src/services/shareEncryption';
import { getSharedChatUrl } from '@openmates/ui/src/services/sharedChatKeyStorage';
import { buildShortUrlDecided, encryptShareUrl, generateShortUrlParts } from '@openmates/ui/src/services/shortUrlEncryption';
import { stopChatSharing } from '@openmates/ui/src/services/stopChatSharing';

export type ShareTarget = { kind: 'chat'; chat: Chat } | { kind: 'embed'; embedId: string; chat: Chat };

export interface ShareTerms {
	/** Seconds; 0 is no limit. */
	duration: ShareDuration;
	/** Empty: none. */
	password: string;
	/** Whoever opens a chat sees what was hidden from the AI. */
	showPrivate: boolean;
}

export const PASSWORD_LENGTH = 10;
export const NO_TERMS: ShareTerms = { duration: 0, password: '', showPrivate: false };
/** A long link still works, so nobody waits longer than this for a short one. */
const SHORT_LINK_MS = 5000;

/** The link was not made, and the server did not confirm that nothing is open either. */
export class MayBeOpen extends Error {}

/** The person's own chat: only then there are options, and only then sharing can be stopped. */
export const isOwn = (chat: Chat): boolean => !chat.is_shared_by_others && !isPublicChat(chat.chat_id);

async function ask(path: string, method: 'POST' | 'DELETE', body?: unknown, signal?: AbortSignal): Promise<void> {
	const response = await fetch(getApiEndpoint(path), {
		method,
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		credentials: 'include',
		body: body === undefined ? undefined : JSON.stringify(body),
		signal
	});
	if (!response.ok) throw new Error(`${method} ${path.split('/').slice(0, 4).join('/')} was refused with status ${response.status}`);
	const result: { success?: boolean } = await response.json();
	if (result.success !== true) throw new Error('The server did not confirm the change');
}

async function chatKey(chatId: string): Promise<Uint8Array> {
	const key = chatKeyManager.getKeySync(chatId) ?? (await chatKeyManager.getKey(chatId));
	if (!key) throw new Error('The key of the chat is not on this device');
	return key;
}

/** Undefined when no short link could be stored; the long one is used then. */
async function shortLink(long: string, target: ShareTarget, terms: ShareTerms): Promise<string | undefined> {
	const { token, shortKey } = generateShortUrlParts();
	const encrypted = await encryptShareUrl(long, token, shortKey);
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(), SHORT_LINK_MS);
	try {
		await ask(
			'/v1/share/short-url',
			'POST',
			{
				token,
				encrypted_url: encrypted,
				content_type: target.kind,
				content_id: target.kind === 'chat' ? target.chat.chat_id : target.embedId,
				password_protected: !!terms.password,
				ttl_seconds: terms.duration || null
			},
			stop.signal
		);
	} catch (error) {
		console.warn('[timeline/share] no short link, the long one is used', error);
		return undefined;
	} finally {
		clearTimeout(timer);
	}
	return buildShortUrlDecided(token, shortKey);
}

/** The only readable words that go to the server for a link: the same for everybody, nothing of the content. */
const GENERAL = { chat: 'A chat for you', embed: 'An answer for you', line: 'Shared with OpenMates' };

/** The app's own note on this device that an embed is shared: read from its row, where the settings read it too. */
async function embedNoted(embedId: string): Promise<boolean> {
	const transaction = await chatDB.getTransaction(['embeds'], 'readonly');
	return new Promise((resolve, reject) => {
		const row = transaction.objectStore('embeds').get(`embed:${embedId}`);
		row.onsuccess = () => resolve(row.result?.is_shared === true);
		row.onerror = () => reject(row.error);
	});
}

async function noteEmbed(embedId: string, shared: boolean): Promise<void> {
	const transaction = await chatDB.getTransaction(['embeds'], 'readwrite');
	const store = transaction.objectStore('embeds');
	await new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
		transaction.onabort = () => reject(transaction.error);
		const row = store.get(`embed:${embedId}`);
		row.onsuccess = () => {
			if (row.result) store.put({ ...row.result, is_shared: shared, is_private: !shared });
		};
	});
	window.dispatchEvent(new CustomEvent(shared ? 'embedShared' : 'embedSharingStopped', { detail: { embed_id: embedId } }));
}

async function openChat(chat: Chat, terms: ShareTerms): Promise<string> {
	const id = chat.chat_id;
	const key = await chatKey(id);
	const blob = await generateShareKeyBlob(id, uint8ArrayToBase64(key), terms.duration, terms.password || undefined);
	const long = `${location.origin}/share/chat/${id}#key=${blob}`;
	const short = await shortLink(long, { kind: 'chat', chat }, terms);
	const kept = short ? await encryptWithChatKey(short, key) : null;
	await ask('/v1/share/chat/metadata', 'POST', {
		chat_id: id,
		is_shared: true,
		share_pii: terms.showPrivate,
		encrypted_shared_short_url: kept,
		// Takes the place of what an earlier link may have stored readable.
		title: GENERAL.chat,
		summary: GENERAL.line,
		share_cta_text: GENERAL.chat,
		category: 'openmates_official',
		icon: '',
		follow_up_suggestions: [],
		image_bubbles: []
	});
	const now = await chatDB.getChat(id);
	if (now) await chatDB.updateChat({ ...now, is_shared: true, is_private: false, share_pii: terms.showPrivate, encrypted_shared_short_url: kept });
	window.dispatchEvent(new CustomEvent('chatShared', { detail: { chat_id: id } }));
	return short ?? long;
}

async function openEmbed(target: ShareTarget & { kind: 'embed' }, terms: ShareTerms): Promise<string> {
	const blob = await generateEmbedShareKeyBlob(target.embedId, terms.duration, terms.password || undefined);
	const long = `${location.origin}/share/embed/${target.embedId}#key=${blob}`;
	const short = await shortLink(long, target, terms);
	await ask('/v1/share/embed/metadata', 'POST', { embed_id: target.embedId, is_shared: true, title: GENERAL.embed, description: GENERAL.line });
	await noteEmbed(target.embedId, true);
	return short ?? long;
}

/** The part of a short link the server knows it by; undefined for a long link. */
export const tokenOf = (link: string): string | undefined => /\/s\/#?([A-Za-z0-9]{6,12})(?:[#-]|$)/.exec(link)?.[1];

/** Closes the link on the server first; rejects when that was not confirmed, and then nothing has changed here. */
export async function stopSharing(target: ShareTarget, link?: string): Promise<void> {
	if (target.kind === 'chat') return stopChatSharing(target.chat.chat_id);
	await ask('/v1/share/embed/metadata', 'POST', { embed_id: target.embedId, is_shared: false });
	const token = link && tokenOf(link);
	if (token) {
		// The embed is closed already; without this the same short link would open it again once it is shared anew.
		await ask(`/v1/share/short-url/${token}`, 'DELETE');
	}
	await noteEmbed(target.embedId, false);
}

/**
 * Shares and gives back the link. `before`: the link that these terms replace; it is closed first,
 * so that a password or an end date cannot be passed by with the old one.
 */
export async function share(target: ShareTarget, terms: ShareTerms, before?: string): Promise<string> {
	const { chat } = target;
	if (!canShareChat(chat, get(authStore).isAuthenticated)) throw new Error('This chat cannot be shared');
	if (!isOwn(chat)) {
		const link = isPublicChat(chat.chat_id) ? `${location.origin}/#chat-id=${chat.chat_id}` : await getSharedChatUrl(chat.chat_id);
		if (!link || target.kind !== 'chat') throw new Error('The link of this shared chat is not on this device');
		return link;
	}
	if (terms.password.length > PASSWORD_LENGTH) throw new Error('The password is too long');
	if (before) await stopSharing(target, before);
	try {
		return await (target.kind === 'chat' ? openChat(chat, terms) : openEmbed(target, terms));
	} catch (error) {
		// The short link may have opened the chat already; without a link in the person's hands it is closed again.
		try {
			await stopSharing(target);
		} catch (stillOpen) {
			console.error('[timeline/share] closing after a failure failed', stillOpen);
			throw new MayBeOpen('Sharing failed and was not confirmed as closed', { cause: error });
		}
		throw error;
	}
}

/** What is open now: a shared chat with its kept link, or only that something is shared. */
export async function sharedNow(target: ShareTarget): Promise<{ shared: boolean; link?: string }> {
	if (target.kind === 'embed') return { shared: await embedNoted(target.embedId) };
	const chat = (await chatDB.getChat(target.chat.chat_id)) ?? target.chat;
	if (!isOwn(chat) || !chat.is_shared) return { shared: false };
	const kept = chat.encrypted_shared_short_url;
	if (!kept) return { shared: true };
	const link = await decryptWithChatKey(kept, await chatKey(chat.chat_id), { chatId: chat.chat_id, fieldName: 'encrypted_shared_short_url' });
	return link ? { shared: true, link } : { shared: true };
}
