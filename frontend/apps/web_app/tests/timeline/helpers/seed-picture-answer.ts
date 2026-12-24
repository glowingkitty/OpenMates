/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Stores one real chat whose answer carries a picture, for the drawing test. The committed
 * reply fixtures have no generated picture, so the answer shows a picture the signed-in
 * browser has just uploaded through the normal encrypted upload. The chat is written by the
 * paired npm CLI with its own chat key, encrypted exactly like history of the account, and the
 * picture is stored as an embed of this chat with its own keys (a chat only receives its own
 * embeds). The page has to sync, decrypt and draw it like any other chat. No inference.
 */
import type { Page } from '@playwright/test';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pairDirectChatCli } = require('../../helpers/direct-chat-cli');
const { workflowCliEnv } = require('../../helpers/workflow-cli-e2e-helpers');
const { CLI_DIST, deriveApiUrl } = require('../../helpers/cli-test-helpers');

const SOURCE = String.raw`
const { pathToFileURL } = require('node:url');
const { randomUUID, randomBytes, createHash, webcrypto } = require('node:crypto');
const [, modulePath, sourceChatId, title, words, details] = process.argv;
(async () => {
	const { OpenMatesClient } = await import(pathToFileURL(modulePath).href);
	const client = OpenMatesClient.load({ apiUrl: process.env.OPENMATES_API_URL });
	const owner = await client.whoAmI();
	if (!owner.id) throw Error('Expected a paired account');
	const hash = (value) => createHash('sha256').update(value).digest('hex');
	const encrypt = async (value, key) => {
		const iv = randomBytes(12);
		const cryptoKey = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
		const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, Buffer.from(value));
		return Buffer.concat([iv, Buffer.from(sealed)]).toString('base64');
	};
	const read = async (id) => {
		await client.ensureSynced(true, [id], { personal: true });
		const window = await client.getChatMessagesWindow(id, {
			direction: 'latest', limit: 10, respectCompressionBoundary: false
		});
		return window.messages;
	};
	const uploaded = (await read(sourceChatId)).filter((m) => m.role === 'user').map((m) => m.content).join('\n');
	const uploadedId = uploaded.match(/"embed_id"\s*:\s*"([0-9a-f-]{36})"/)?.[1];
	if (!uploadedId) throw Error('The sent message has no picture');
	const picture = await client.getEmbed(uploadedId, { preferCache: true, chatId: sourceChatId });
	const missing = ['files', 'aes_key', 's3_base_url'].filter((field) => !picture?.content?.[field]);
	if (missing.length) throw Error('The sent picture lacks: ' + missing.join(', '));
	const embedId = randomUUID(), assistantId = randomUUID(), embedKey = randomBytes(32);
	const fence = String.fromCharCode(96).repeat(3);
	const answer = [fence + 'json', JSON.stringify({ type: 'image', embed_id: embedId }), fence, '', words].join('\n');
	const chatId = randomUUID(), userId = randomUUID(), chatKey = randomBytes(32);
	const now = Math.floor(Date.now() / 1000);
	const wrappedKey = await encrypt(chatKey, client.getMasterKeyBytes());
	const { ws } = await client.openWsClient({ taskUpdateJobs: false });
	const send = async (type, reply, payload) => {
		const requestId = randomUUID();
		const confirmed = ws.waitForMessage(reply, (p) => p.request_id === requestId, 30000);
		await ws.sendAsync(type, { ...payload, request_id: requestId });
		return (await confirmed).payload;
	};
	try {
		const receipt = ws.waitForMessage('encrypted_metadata_stored', (p) => p.chat_id === chatId, 30000);
		await ws.sendAsync('encrypted_chat_metadata', {
			chat_id: chatId, message_id: userId, team_id: null, created_at: now - 1,
			encrypted_content: await encrypt('Show me the bridge at sunset', chatKey),
			encrypted_sender_name: await encrypt('You', chatKey),
			encrypted_category: await encrypt('general_knowledge', chatKey),
			encrypted_title: await encrypt(title, chatKey),
			encrypted_icon: await encrypt('image', chatKey),
			encrypted_chat_category: await encrypt('general_knowledge', chatKey),
			encrypted_chat_key: wrappedKey,
			versions: { messages_v: 2, title_v: 1, metadata_v: 1, last_edited_overall_timestamp: now },
			message_history: [{
				message_id: assistantId, role: 'assistant', created_at: now,
				encrypted_content: await encrypt(answer, chatKey),
				encrypted_sender_name: await encrypt('Assistant', chatKey),
				encrypted_category: await encrypt('general_knowledge', chatKey)
			}]
		});
		await receipt;
		let roles = '';
		for (let attempt = 0; attempt < 30 && !(roles.includes('user') && roles.includes('assistant')); attempt++) {
			if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000));
			roles = (await read(chatId)).map((m) => m.role).join();
		}
		if (!(roles.includes('user') && roles.includes('assistant'))) throw Error('Question and answer are not both stored, roles: ' + roles);
		const stored = await send('store_embed', 'store_embed_confirmed', {
			embed_id: embedId, chat_id: chatId, team_id: null, app_id: 'images', skill_id: 'generate',
			encrypted_content: await encrypt(JSON.stringify({ ...picture.content, title }), embedKey),
			encrypted_type: await encrypt(picture.type, embedKey), status: 'finished',
			hashed_chat_id: hash(chatId), hashed_message_id: hash(assistantId), hashed_user_id: hash(owner.id),
			created_at: now, updated_at: now, version_number: 1
		});
		if (stored.embed_id !== embedId) throw Error('The picture was not stored');
		const base = { hashed_embed_id: hash(embedId), hashed_user_id: hash(owner.id), created_at: now };
		const keys = [
			{ ...base, key_type: 'master', hashed_chat_id: null, encrypted_embed_key: await encrypt(embedKey, client.getMasterKeyBytes()) },
			{ ...base, key_type: 'chat', hashed_chat_id: hash(chatId), encrypted_embed_key: await encrypt(embedKey, chatKey) }
		];
		const keyed = await send('store_embed_keys', 'store_embed_keys_confirmed', { keys });
		if (keyed.created_count !== keys.length || keyed.failed_count !== 0) throw Error('The keys of the picture were not stored');
		const saved = await client.getEmbed(embedId, { chatId });
		if (saved.type !== picture.type || !saved.content?.files) throw Error('The stored picture cannot be read back');
		if (details) {
			const kept = ws.waitForMessage('post_processing_metadata_stored', (p) => p.chat_id === chatId, 30000);
			await ws.sendAsync('update_post_processing_metadata', {
				chat_id: chatId,
				encrypted_card_meta: await encrypt(JSON.stringify({ v: 1, updatedAt: Date.now(), ...JSON.parse(details) }), chatKey),
				encrypted_chat_key: wrappedKey
			});
			await kept;
		}
		process.stdout.write(JSON.stringify({ chatId }));
	} finally {
		ws.close();
	}
})().catch((error) => { console.error('Picture answer:', error.message); process.exit(1); });
`;

/** Card details as the server would have made them; stored encrypted with the chat key. */
export interface SeededDetails {
	line?: string;
	doneMeans?: { text: string; checked: boolean }[];
	question?: { heading: string; text: string; choices: { id: string; label: string }[] };
}

/**
 * Returns the id of the new chat. `sourceChatId` is the chat the picture was sent in. `details`
 * needs a server that has card details switched on; any other server never confirms them.
 */
export async function seedPictureAnswer(
	page: Page,
	sourceChatId: string,
	title: string,
	words: string,
	details?: SeededDetails
): Promise<string> {
	const apiUrl = process.env.PLAYWRIGHT_TEST_API_URL || deriveApiUrl(process.env.PLAYWRIGHT_TEST_BASE_URL || '');
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-picture-'));
	await pairDirectChatCli(page, apiUrl, home, CLI_DIST);
	const modulePath = path.join(path.dirname(CLI_DIST), 'cli-internal-client.js');
	const out: string = execFileSync('node', ['-e', SOURCE, modulePath, sourceChatId, title, words, details ? JSON.stringify(details) : ''], {
		env: workflowCliEnv(apiUrl, home),
		encoding: 'utf8',
		timeout: 150_000
	});
	return JSON.parse(out.trim()).chatId;
}
