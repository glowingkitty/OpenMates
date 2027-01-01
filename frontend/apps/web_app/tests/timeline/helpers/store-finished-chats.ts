/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Stores finished chats with results through the paired npm CLI client: every chat with its own
 * chat key, every result (embed) with its own key, encrypted on the client and sent over the same
 * socket messages a client uses for its history. No inference, nothing is replaced in the page:
 * the page has to sync, decrypt and draw these chats like any other.
 *
 * `at` is the time the client gives the chat and its answer. Do not rely on the server keeping it as
 * the chat's own time: storing an answer that comes with the chat as history can overwrite it. A test
 * that needs chats in the past sets their times afterwards (`setChatTimes`, isolated-chat-dates.ts).
 */
import type { Page } from '@playwright/test';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pairDirectChatCli } = require('../../helpers/direct-chat-cli');
const { workflowCliEnv } = require('../../helpers/workflow-cli-e2e-helpers');
const { CLI_DIST, deriveApiUrl } = require('../../helpers/cli-test-helpers');

export interface StoredEmbed {
	id: string;
	/** The stored type name, e.g. `image`, `website`, `app_skill_use`. */
	type: string;
	appId: string;
	skillId: string;
	/** Fields, or the text exactly as the server stores a result. */
	content: Record<string, unknown> | string;
	/** Set for one result of a search: it shares the key of its parent. */
	parentId?: string;
}

export interface FinishedChat {
	id: string;
	title: string;
	icon: string;
	category: string;
	question: string;
	/** What stands in the question for private details; stored encrypted beside it, as a client does. */
	hidden?: { placeholder: string; original: string; type: string }[];
	/** Empty: the question is still without an answer (such a chat cannot have results). */
	answer: string;
	/** The model the answer names, stored encrypted beside it; without one the answer names none. */
	model?: string;
	/** Messages between the question and the answer, oldest first, for a chat longer than one page. */
	between?: { role: 'user' | 'assistant'; content: string }[];
	/** This many messages share each second (default 1), so that a page can end between equal times. */
	perSecond?: number;
	/** The chat's stored summary, as the app writes it after an answer. */
	summary?: string;
	/** Suggested next questions, stored as a client stores them after an answer. */
	followUps?: string[];
	/** Unix seconds of the answer. */
	at: number;
	embeds: StoredEmbed[];
	/** System events after the answer, as clients store them; '$answer' stands for the answer's id. */
	events?: Record<string, unknown>[];
}

const SOURCE = String.raw`
const { pathToFileURL } = require('node:url');
const { randomUUID, randomBytes, createHash, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
(async () => {
	const { OpenMatesClient } = await import(pathToFileURL(process.argv[1]).href);
	const chats = JSON.parse(readFileSync(process.argv[2], 'utf8'));
	const client = OpenMatesClient.load({ apiUrl: process.env.OPENMATES_API_URL });
	const owner = await client.whoAmI();
	if (!owner.id || client.getActiveTeamId()) throw Error('Expected a paired personal account');
	const hash = (value) => createHash('sha256').update(value).digest('hex');
	const encrypt = async (value, key) => {
		const iv = randomBytes(12);
		const cryptoKey = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
		const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, Buffer.from(value));
		return Buffer.concat([iv, Buffer.from(sealed)]).toString('base64');
	};
	const master = client.getMasterKeyBytes();
	const { ws } = await client.openWsClient({ taskUpdateJobs: false });
	const send = async (type, reply, payload) => {
		const requestId = randomUUID();
		const confirmed = ws.waitForMessage(reply, (p) => p.request_id === requestId, 30000);
		await ws.sendAsync(type, { ...payload, request_id: requestId });
		return (await confirmed).payload;
	};
	const store = async (chat) => {
		const chatKey = randomBytes(32), userId = randomUUID(), assistantId = randomUUID();
		const events = (chat.events || []).map((event) => JSON.stringify(event).replaceAll('$answer', assistantId));
		const between = chat.between || [];
		const history = [...between, ...(chat.answer ? [{ role: 'assistant', content: chat.answer }] : [])];
		const receipt = ws.waitForMessage('encrypted_metadata_stored', (p) => p.chat_id === chat.id, 30000);
		await ws.sendAsync('encrypted_chat_metadata', {
			chat_id: chat.id, message_id: userId, team_id: null, created_at: chat.at - history.length,
			encrypted_content: await encrypt(chat.question, chatKey),
			...(chat.hidden ? { encrypted_pii_mappings: await encrypt(JSON.stringify(chat.hidden), chatKey) } : {}),
			encrypted_sender_name: await encrypt('You', chatKey),
			encrypted_category: await encrypt(chat.category, chatKey),
			encrypted_title: await encrypt(chat.title, chatKey),
			encrypted_icon: await encrypt(chat.icon, chatKey),
			encrypted_chat_category: await encrypt(chat.category, chatKey),
			encrypted_chat_key: await encrypt(chatKey, master),
			...(chat.summary ? { encrypted_chat_summary: await encrypt(chat.summary, chatKey) } : {}),
			versions: { messages_v: 1 + history.length + events.length, title_v: 1, metadata_v: 1, last_edited_overall_timestamp: chat.at },
			...(history.length ? { message_history: [...await Promise.all(history.map(async (m, i) => ({
				message_id: i === history.length - 1 ? assistantId : randomUUID(), role: m.role,
				created_at: chat.at - Math.floor((history.length - 1 - i) / (chat.perSecond || 1)),
				encrypted_content: await encrypt(m.content, chatKey),
				encrypted_sender_name: await encrypt(m.role === 'user' ? 'You' : 'Assistant', chatKey),
				encrypted_category: await encrypt(chat.category, chatKey),
				...(chat.model && m.role === 'assistant' ? { encrypted_model_name: await encrypt(chat.model, chatKey) } : {})
			}))), ...await Promise.all(events.map(async (event, i) => ({
				message_id: randomUUID(), role: 'system', created_at: chat.at + 1 + i,
				encrypted_content: await encrypt(event, chatKey)
			})))] } : {})
		});
		await receipt;
		if (!chat.answer && (chat.embeds.length || events.length)) throw Error(chat.title + ': results or events without an answer');
		// The server goes on writing the messages one by one after its receipt, the newest last: a page
		// opened earlier would rightly show a chat with only its first ones.
		const complete = (found, stored) => found.includes('user') && (!history.length || stored.some((m) => [m.id, m.clientMessageId].includes(assistantId)));
		let roles = '', newest = [];
		for (let attempt = 0; attempt < 90 && !complete(roles, newest); attempt++) {
			if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000));
			await client.ensureSynced(true, [chat.id], { personal: true });
			const window = await client.getChatMessagesWindow(chat.id, {
				direction: 'latest', limit: 10 + events.length, respectCompressionBoundary: false
			});
			newest = window.messages;
			roles = newest.map((m) => m.role).join();
		}
		if (!complete(roles, newest)) throw Error(chat.title + ': stored roles are only ' + roles);
		const keys = new Map(chat.embeds.filter((e) => !e.parentId).map((e) => [e.id, randomBytes(32)]));
		for (const embed of chat.embeds) {
			const key = keys.get(embed.parentId || embed.id);
			if (!key) throw Error(chat.title + ': a result without its parent');
			const found = chat.embeds.filter((e) => e.parentId === embed.id).map((e) => e.id);
			const stored = await send('store_embed', 'store_embed_confirmed', {
				embed_id: embed.id, chat_id: chat.id, team_id: null, app_id: embed.appId, skill_id: embed.skillId,
				...(embed.parentId ? { parent_embed_id: embed.parentId } : {}),
				...(found.length ? { embed_ids: found } : {}),
				encrypted_content: await encrypt(typeof embed.content === 'string' ? embed.content : JSON.stringify(embed.content), key),
				encrypted_type: await encrypt(embed.type, key), status: 'finished',
				hashed_chat_id: hash(chat.id), hashed_message_id: hash(assistantId), hashed_user_id: hash(owner.id),
				created_at: chat.at, updated_at: chat.at, version_number: 1
			});
			if (stored.embed_id !== embed.id) throw Error(chat.title + ': the ' + embed.type + ' was not stored');
		}
		const wrappers = [];
		for (const [id, key] of keys) {
			const base = { hashed_embed_id: hash(id), hashed_user_id: hash(owner.id), created_at: chat.at };
			wrappers.push(
				{ ...base, key_type: 'master', hashed_chat_id: null, encrypted_embed_key: await encrypt(key, master) },
				{ ...base, key_type: 'chat', hashed_chat_id: hash(chat.id), encrypted_embed_key: await encrypt(key, chatKey) }
			);
		}
		if (wrappers.length) {
			const kept = await send('store_embed_keys', 'store_embed_keys_confirmed', { keys: wrappers });
			if (kept.created_count !== wrappers.length || kept.failed_count !== 0) throw Error(chat.title + ': the keys were not stored');
		}
		for (const embed of chat.embeds.filter((e) => !e.parentId)) {
			const saved = await client.getEmbed(embed.id, { chatId: chat.id });
			if (saved.type !== embed.type) throw Error(chat.title + ': stored as ' + saved.type + ' instead of ' + embed.type);
		}
		if (chat.followUps) {
			const kept = ws.waitForMessage('post_processing_metadata_stored', (p) => p.chat_id === chat.id, 30000);
			await ws.sendAsync('update_post_processing_metadata', {
				chat_id: chat.id, encrypted_follow_up_suggestions: await encrypt(JSON.stringify(chat.followUps), chatKey)
			});
			await kept;
		}
	};
	try {
		for (const chat of chats) await store(chat);
		process.stdout.write(JSON.stringify({ stored: chats.length }));
	} finally {
		ws.close();
	}
})().catch((error) => { console.error('Finished chats:', error.message); process.exit(1); });
`;

/**
 * Stores `chats` on the account signed in on `page`, in the given order. Throws unless all are stored.
 * `afterwards` may use the same signed-in CLI home, e.g. to file the chats into projects.
 */
export async function storeFinishedChats(
	page: Page,
	chats: FinishedChat[],
	afterwards?: (apiUrl: string, home: string) => Promise<void>
): Promise<void> {
	const apiUrl = process.env.PLAYWRIGHT_TEST_API_URL || deriveApiUrl(process.env.PLAYWRIGHT_TEST_BASE_URL || '');
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-finished-'));
	try {
		await pairDirectChatCli(page, apiUrl, home, CLI_DIST);
		const list = path.join(home, 'chats.json');
		fs.writeFileSync(list, JSON.stringify(chats), { mode: 0o600 });
		const out: string = execFileSync('node', ['-e', SOURCE, path.join(path.dirname(CLI_DIST), 'cli-internal-client.js'), list], {
			env: workflowCliEnv(apiUrl, home),
			encoding: 'utf8',
			timeout: 60_000 + chats.length * 40_000
		});
		const { stored } = JSON.parse(out.trim());
		if (stored !== chats.length) throw new Error(`Stored ${stored} of ${chats.length} chats.`);
		await afterwards?.(apiUrl, home);
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
}
