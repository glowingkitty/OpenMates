/**
 * What a person deletes is also gone on a device that was offline meanwhile: the message, its
 * words and the picture made from it, in the app and on the timeline. Everything else stays.
 *
 * Two devices of one account. The second one has both chats and their pictures, then loses its
 * connection. The first device sends the deletion of one of the two answers (from its note: the page has
 * no button for one message). Then the second device returns.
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

const log = (message: string, meta?: Record<string, unknown>) => console.log(`[RETURNING] ${message}`, meta ?? '');
/** Long enough for the reconnect and the sync phases after it. */
const RETURN_MS = 45_000;
/** Notes a miss and goes on, so one run shows everything that stays behind. */
const softly = expect.configure({ soft: true });

const comparison = (one: string, two: string): string => `Here is how the two compare:

| Property | ${one} | ${two} |
|---|---|---|
| Price per metre | 180 € | 45 € |
| Scratches | Can be sanded | Stay visible |

For a kitchen that is used a lot, ${one} is a good middle way.`;

const chatOf = (title: string, question: string, answer: string, ago: number): FinishedChat => ({
	id: randomUUID(), title, question, answer, icon: 'file-text', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - ago, embeds: []
});

const answerOf = (chatId: string): string => {
	const id = sql(`SELECT COALESCE(client_message_id, id::text) FROM messages WHERE chat_id::text = '${chatId}' AND role = 'assistant';`)[0];
	if (!/^[0-9a-zA-Z-]+$/.test(id ?? '')) throw new Error('Expected one stored answer');
	return id;
};

/** Whether the device still has this message stored. */
const stored = (page: any, id: string): Promise<boolean> => page.evaluate(async (message: string) => {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open('chats_db');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	try {
		const name = db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages';
		return await new Promise<boolean>((resolve, reject) => {
			const request = db.transaction(name).objectStore(name).get(message);
			request.onsuccess = () => resolve(!!request.result);
			request.onerror = () => reject(request.error);
		});
	} finally { db.close(); }
}, id);

const cardWords = (page: any, chatId: string): Promise<string> =>
	page.locator(`[data-card-id="${chatId}"]`).getByTestId('tl-card-pic').first().innerText({ timeout: 20_000 }).then((words: string) => words.replace(/\s+/g, ' '), () => 'no card');

async function openTimeline(page: any, query = 'day=day'): Promise<void> {
	await page.goto(`/?${query}`);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
}

test.beforeEach(() => {
	test.skip(process.env.OPENMATES_CI_ISOLATED !== '1', 'Reads and changes rows in the disposable database of isolated CI');
});

// contract-test: direct surface=gui.web assertions=storage.deletion.global-authoritative,sync.deletion.offline-device-catches-up
test('a device that was offline drops a deleted answer when it returns and keeps the rest', async ({ page, browser }: any, testInfo: any) => {
	const account = getTestAccount();
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	test.setTimeout(600_000);
	const seen: unknown[] = [];
	const deleted = chatOf('Kitchen worktops', 'Which worktop is better?', comparison('Oak', 'Laminate'), 900);
	const kept = chatOf('Garden paths', 'Which path is better?', comparison('Granite', 'Gravel'), 1800);
	let second: any;
	try {
		await loginToTestAccount(page, log);
		await storeFinishedChats(page, [deleted, kept]);
		const answers = { deleted: answerOf(deleted.id), kept: answerOf(kept.id) };

		second = await createIsolatedBrowserContext(browser, declareTestState({ browserStorage: 'fresh', account: 'same account, second device',
			chat: 'two stored chats, each with one answer', notifications: 'default', securityReminders: 'default' }), { baseURL: new URL(page.url()).origin });
		const other = await second.newPage();
		// Closes the connection for real: the browser's own offline mode leaves an open one alive.
		const network = await installOfflineWebSocketControl(other);
		await loginToTestAccount(other, log);
		const answer = other.getByTestId('tl-msg-assistant');
		const look = async (step: string): Promise<{ deletedStored: boolean; keptStored: boolean; deletedCard: string; keptCard: string }> => {
			const now = { deletedStored: await stored(other, answers.deleted), keptStored: await stored(other, answers.kept), deletedCard: await cardWords(other, deleted.id), keptCard: await cardWords(other, kept.id) };
			seen.push({ step, ...now });
			log(step, now);
			await testInfo.attach(step, { body: await other.screenshot(), contentType: 'image/png' });
			return now;
		};
		for (const chat of [deleted, kept]) {
			await openTimeline(other, `card=${chat.id}&mode=chat`);
			await expect(answer).toHaveCount(1, { timeout: 30_000 });
			await expect(answer).toContainText('Price per metre');
		}
		await openTimeline(other);
		await expect.poll(() => cardWords(other, deleted.id), { timeout: 60_000 }).toMatch(/oak/i);
		await expect.poll(() => cardWords(other, kept.id), { timeout: 60_000 }).toMatch(/granite/i);
		await look('1-second-device-before');

		await network.setOffline(true);
		await expect.poll(() => other.evaluate(() => navigator.onLine)).toBe(false);
		// The page has no button for one message: the open deletion is written down, and the next start sends it.
		await noteMessageDeletion(page, deleted.id, answers.deleted);
		await openTimeline(page);
		await expect.poll(() => sql(`SELECT count(*) FROM messages WHERE chat_id::text = '${deleted.id}';`)[0], { timeout: 75_000 }).toBe('1');
		expect((await look('2-second-device-offline')).deletedStored, 'the second device heard nothing yet').toBe(true);

		await network.setOffline(false);
		await softly.poll(() => stored(other, answers.deleted), { timeout: RETURN_MS, message: 'reconnected: the deleted answer leaves the device' }).toBe(false);
		await look('3-second-device-reconnected');

		await openTimeline(other);
		await softly.poll(() => stored(other, answers.deleted), { timeout: RETURN_MS, message: 'after a reload: the deleted answer leaves the device' }).toBe(false);
		await softly.poll(() => cardWords(other, deleted.id), { timeout: RETURN_MS, message: 'the picture of the deleted answer is gone' }).not.toMatch(/oak|laminate/i);
		await softly.poll(() => cardWords(other, kept.id), { timeout: 15_000, message: 'the picture of the other answer stays' }).toMatch(/granite/i);
		await look('4-timeline-after-reload');

		await openTimeline(other, `card=${deleted.id}&mode=chat`);
		await expect(other.getByTestId('tl-msg-user')).toHaveCount(1, { timeout: 30_000 });
		await softly(answer, 'the app no longer shows the deleted answer').toHaveCount(0, { timeout: 30_000 });
		await look('5-app-deleted-answer');

		await openTimeline(other, `card=${kept.id}&mode=chat`);
		await expect(answer).toHaveCount(1, { timeout: 30_000 });
		await expect(answer, 'the other answer stays').toContainText('Price per metre', { timeout: 30_000 });
		await look('6-app-other-answer');

		// Opening the chats may have fetched them again: is the timeline right at least now?
		await openTimeline(other);
		expect((await look('7-timeline-after-opening')).keptStored, 'the other answer is still stored').toBe(true);
	} finally {
		await testInfo.attach('what-stays-behind', { body: JSON.stringify(seen, null, 1), contentType: 'application/json' });
		await second?.close();
	}
});
