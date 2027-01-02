/**
 * What a person deletes stays deleted when the page goes away right after: a reload after 0, 1 and
 * 3 seconds, a closed tab and no connection at the time. An open deletion of one single message, written
 * down on the device, is sent as well (the page has no button for it). In every
 * case the server has to hear of it, and a second device must not show it any more.
 */
import { randomUUID } from 'node:crypto';
import { test, expect } from './helpers/cookie-audit';
import { getTestAccount } from './signup-flow-helpers';
import { skipWithoutCredentials } from './helpers/env-guard';
import { createIsolatedBrowserContext, declareTestState, loginToTestAccount } from './helpers/chat-test-helpers';
import { installOfflineWebSocketControl } from './helpers/cross-client-draft-sync';
import { noteMessageDeletion } from './helpers/note-message-deletion';
import { sql } from './timeline/helpers/isolated-chat-dates';
import { storeFinishedChats, type FinishedChat } from './timeline/helpers/store-finished-chats';

const log = (message: string, meta?: Record<string, unknown>) => console.log(`[SURVIVES] ${message}`, meta ?? '');
const softly = expect.configure({ soft: true });
/** Long enough for the reconnect and everything a sync writes after it. */
const SETTLE_MS = 45_000;

const chatOf = (title: string, ago: number): FinishedChat => ({
	id: randomUUID(), title, question: `What about ${title.toLowerCase()}?`, answer: `A short answer about ${title.toLowerCase()}.`,
	icon: 'file-text', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - ago, embeds: []
});

/** The ids of all chats and messages this device has stored. */
const onDevice = (page: any): Promise<string[]> => page.evaluate(async () => {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open('chats_db');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	try {
		const names = ['chats', 'messages', 'saved_messages_v34'].filter((name) => db.objectStoreNames.contains(name));
		const keys = await Promise.all(names.map((name) => new Promise<string[]>((resolve, reject) => {
			const request = db.transaction(name).objectStore(name).getAllKeys();
			request.onsuccess = () => resolve(request.result.map(String));
			request.onerror = () => reject(request.error);
		})));
		return keys.flat();
	} finally { db.close(); }
});

const chatsOnServer = (id: string): string => sql(`SELECT count(*) FROM chats WHERE id::text = '${id}';`)[0];

async function openTimeline(page: any, query = 'day=day'): Promise<void> {
	await page.goto(`/?${query}`);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
}

/** Deletes one chat in its menu and returns as soon as the chat has left the device. */
async function deleteChat(page: any, id: string): Promise<void> {
	await openTimeline(page, `card=${id}&mode=chat`);
	await expect.poll(() => onDevice(page), { timeout: 60_000 }).toContain(id);
	await page.getByTestId('tl-more').click();
	page.once('dialog', (dialog: any) => dialog.accept());
	await page.getByTestId('tl-menu-delete').click();
	await expect.poll(() => onDevice(page), { timeout: 15_000, intervals: [20] }).not.toContain(id);
}

test.beforeEach(() => {
	test.skip(process.env.OPENMATES_CI_ISOLATED !== '1', 'Reads and changes rows in the disposable database of isolated CI');
});

// contract-test: direct surface=gui.web assertions=storage.deletion.global-authoritative,sync.deletion.confirmed-by-the-server
test('a deletion is not lost when the page goes away right after it', async ({ page, browser }: any, testInfo: any) => {
	const account = getTestAccount();
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	test.setTimeout(900_000);
	const chats = {
		'reload at once': chatOf('Paint colours', 600), 'reload after 1 s': chatOf('Roof tiles', 900), 'reload after 3 s': chatOf('Door handles', 1200),
		'tab closed': chatOf('Window frames', 1500), 'no connection': chatOf('Floor boards', 1800)
	};
	const kept = chatOf('Garden paths', 2100);
	const oneMessage = chatOf('Kitchen lamps', 2400);
	const network = await installOfflineWebSocketControl(page);
	let second: any;
	try {
		await loginToTestAccount(page, log);
		await storeFinishedChats(page, [...Object.values(chats), kept, oneMessage]);
		const answer = sql(`SELECT COALESCE(client_message_id, id::text) FROM messages WHERE chat_id::text = '${oneMessage.id}' AND role = 'assistant';`)[0];
		expect(answer).toMatch(/^[0-9a-zA-Z-]+$/);

		const staysGone = async (on: any, step: string, id: string, confirmed: () => string, left: string): Promise<void> => {
			await softly.poll(confirmed, { timeout: SETTLE_MS, message: `${step}: the server deleted it` }).toBe(left);
			await softly.poll(() => onDevice(on), { timeout: SETTLE_MS, message: `${step}: it is not on the device` }).not.toContain(id);
			await on.waitForTimeout(3_000); // playwright-determinism: allow (proves that it does not come back later; nothing on the page announces that)
			softly(await onDevice(on), `${step}: it does not come back`).not.toContain(id);
			await testInfo.attach(step.replace(/\W+/g, '-'), { body: await on.screenshot(), contentType: 'image/png' });
		};

		for (const [step, wait] of [['reload at once', 0], ['reload after 1 s', 1_000], ['reload after 3 s', 3_000]] as const) {
			const { id } = chats[step];
			await deleteChat(page, id);
			await page.waitForTimeout(wait); // playwright-determinism: allow (the time between the deletion and the reload is what is tested)
			await openTimeline(page);
			await staysGone(page, step, id, () => chatsOnServer(id), '0');
		}

		const tab = await page.context().newPage();
		await deleteChat(tab, chats['tab closed'].id);
		await tab.close();
		await openTimeline(page);
		await staysGone(page, 'tab closed', chats['tab closed'].id, () => chatsOnServer(chats['tab closed'].id), '0');

		const offline = chats['no connection'].id;
		await openTimeline(page, `card=${offline}&mode=chat`);
		await expect.poll(() => onDevice(page), { timeout: 60_000 }).toContain(offline);
		await network.setOffline(true);
		await page.getByTestId('tl-more').click();
		page.once('dialog', (dialog: any) => dialog.accept());
		await page.getByTestId('tl-menu-delete').click();
		await expect.poll(() => onDevice(page), { timeout: 15_000 }).not.toContain(offline);
		expect(chatsOnServer(offline), 'the server heard nothing yet').toBe('1');
		await network.setOffline(false);
		await openTimeline(page);
		await staysGone(page, 'no connection', offline, () => chatsOnServer(offline), '0');

		// The page has no button for one message: its open deletion is written down as the app does it. No proof of a button.
		await openTimeline(page, `card=${oneMessage.id}&mode=chat`);
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 60_000 });
		await expect.poll(() => onDevice(page), { timeout: 30_000 }).toContain(answer);
		await noteMessageDeletion(page, oneMessage.id, answer);
		await openTimeline(page, `card=${oneMessage.id}&mode=chat`);
		await staysGone(page, 'one message', answer, () => sql(`SELECT count(*) FROM messages WHERE chat_id::text = '${oneMessage.id}';`)[0], '1');
		await openTimeline(page, `card=${oneMessage.id}&mode=chat`);
		await softly(page.getByTestId('tl-msg-user'), 'the question stays').toHaveCount(1, { timeout: 30_000 });
		await softly(page.getByTestId('tl-msg-assistant'), 'the answer is no longer shown').toHaveCount(0, { timeout: 30_000 });

		// A deletion that can never succeed ends as well: the chat is already gone, or belongs to somebody else.
		const foreign = randomUUID();
		sql(`INSERT INTO chats (id, hashed_user_id) VALUES ('${foreign}', repeat('0', 64));`);
		const open = (): Promise<string | null> => page.evaluate(() => localStorage.getItem('openmates_pending_chat_deletions'));
		await openTimeline(page);
		await softly.poll(open, { timeout: SETTLE_MS, message: 'nothing is left to send' }).toBeNull();
		await page.evaluate((ids: string[]) => localStorage.setItem('openmates_pending_chat_deletions', JSON.stringify(ids)), [chats['reload at once'].id, foreign]);
		await page.reload();
		await softly.poll(open, { timeout: SETTLE_MS, message: 'gone already or not allowed: the note ends' }).toBeNull();
		softly(chatsOnServer(foreign), 'the chat of somebody else stays').toBe('1');

		second = await createIsolatedBrowserContext(browser, declareTestState({ browserStorage: 'fresh', account: 'same account, second device',
			chat: 'what the first device left', notifications: 'default', securityReminders: 'default' }), { baseURL: new URL(page.url()).origin });
		const other = await second.newPage();
		await loginToTestAccount(other, log);
		await openTimeline(other);
		await expect.poll(() => onDevice(other), { timeout: 60_000 }).toContain(kept.id);
		await other.waitForTimeout(5_000); // playwright-determinism: allow (proves that nothing deleted arrives later; nothing on the page announces that)
		const there = await onDevice(other);
		for (const [step, chat] of Object.entries(chats)) softly(there, `second device: ${step}`).not.toContain(chat.id);
		softly(there, 'second device: one message').not.toContain(answer);
		softly(await onDevice(page), 'nothing else was deleted').toContain(kept.id);
		await testInfo.attach('second-device', { body: await other.screenshot(), contentType: 'image/png' });
	} finally {
		await second?.close();
	}
});
