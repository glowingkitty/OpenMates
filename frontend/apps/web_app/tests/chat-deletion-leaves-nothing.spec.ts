/**
 * What a person deletes is gone from the server too, not only from the screen.
 *
 * Regression: the list of deletions took one entry per chat. Every further deleted
 * message of a chat, the chat itself and the account after one deleted message were
 * refused in the background, while the app already showed them as deleted.
 *
 * The rows are counted in the disposable database of the isolated run.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test, expect } from './helpers/cookie-audit';
import { getTestAccount, withMockMarker } from './signup-flow-helpers';
import { skipWithoutCredentials } from './helpers/env-guard';
import { createIsolatedBrowserContext, declareTestState, deleteActiveChat, loginToTestAccount, sendMessage, startNewChat, waitForChatReady } from './helpers/chat-test-helpers';
import { openChatAfterContextSync, waitForContextSyncComplete } from './helpers/chat-hydration';
import { sql } from './timeline/helpers/isolated-chat-dates';

const log = (message: string, meta?: Record<string, unknown>) => console.log(`[DELETION] ${message}`, meta ?? '');
/** A refused deletion is tried again after a minute; an accepted one takes seconds. */
const SERVER_TIME = 75_000;

type Left = { chats: number; messages: number; embeds: number; deletedMessages: number; deletedChats: number };

function left(chatId: string): Left {
	if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new Error('Expected a chat id');
	return JSON.parse(sql(`SELECT json_build_object(
		'chats', (SELECT count(*) FROM chats WHERE id::text = '${chatId}'),
		'messages', (SELECT count(*) FROM messages WHERE chat_id::text = '${chatId}'),
		'embeds', (SELECT count(*) FROM embeds WHERE hashed_chat_id = encode(sha256('${chatId}'), 'hex')),
		'deletedMessages', (SELECT count(*) FROM chat_recovery_chat_deletion_fences WHERE chat_id::text = '${chatId}' AND scope = 'message'),
		'deletedChats', (SELECT count(*) FROM chat_recovery_chat_deletion_fences WHERE chat_id::text = '${chatId}' AND scope IS DISTINCT FROM 'message'));`)[0]);
}

/** Records every look at the server and the app, also after a failed expectation. */
function observer(page: any, testInfo: any) {
	const seen: unknown[] = [];
	return {
		seen,
		async look(step: string, chatId: string, target: any = page) {
			const app = { questions: await target.getByTestId('message-user').count(), answers: await target.getByTestId('message-assistant').count(),
				notices: await target.getByTestId('notification').allTextContents().catch(() => []) };
			seen.push({ step, app, server: left(chatId) });
			log(step, seen.at(-1) as Record<string, unknown>);
			await testInfo.attach(step, { body: await target.screenshot(), contentType: 'image/png' });
		},
		async save() {
			await testInfo.attach('what-is-left', { body: JSON.stringify(seen, null, 1), contentType: 'application/json' });
		}
	};
}

async function chatWithTwoAnswers(page: any): Promise<{ chatId: string; answers: string[] }> {
	await startNewChat(page, log);
	for (const [index, question] of ['What is the capital?', 'And once more, the capital?'].entries()) {
		await sendMessage(page, withMockMarker(question, 'chat_flow_capital'), log);
		await expect(page.getByTestId('message-assistant')).toHaveCount(index + 1, { timeout: 90_000 });
		await expect(page.getByTestId('stop-processing-button')).toBeHidden({ timeout: 60_000 });
	}
	const chatId = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)![1];
	await expect.poll(() => left(chatId).messages, { timeout: 90_000 }).toBe(4);
	const answers = await page.getByTestId('message-assistant').evaluateAll((all: Element[]) =>
		all.map((one) => one.closest('[data-message-id]')?.getAttribute('data-message-id') ?? ''));
	expect(answers.filter(Boolean)).toHaveLength(2);
	for (const id of answers) if (!/^[0-9a-zA-Z-]+$/.test(id)) throw new Error('Unexpected message id');
	// Something made for each answer, as an attached result has it.
	sql(answers.map((id) => `INSERT INTO embeds (id, embed_id, hashed_embed_id, hashed_chat_id, hashed_message_id, hashed_user_id, status, encrypted_content, created_at, updated_at)
		SELECT e.id, e.id::text, encode(sha256(e.id::text::bytea), 'hex'), encode(sha256('${chatId}'), 'hex'), encode(sha256('${id}'), 'hex'), c.hashed_user_id, 'finished', 'invented', 1700000000, 1700000000
		FROM (SELECT gen_random_uuid() AS id) e, chats c WHERE c.id::text = '${chatId}';`).join('\n'));
	expect(left(chatId).embeds).toBe(2);
	return { chatId, answers };
}

async function deleteMessage(page: any, id: string): Promise<void> {
	const message = page.locator(`[data-message-id="${id}"]`).first();
	const remove = page.getByTestId('message-context-menu').locator('.menu-item.delete');
	await expect(async () => {
		if (!(await remove.isVisible())) await message.locator('p').first().click({ button: 'right', timeout: 2_000 });
		await remove.click({ timeout: 2_000 });
		await remove.click({ timeout: 2_000 });
	}).toPass({ timeout: 45_000 });
	await expect(message).toHaveCount(0, { timeout: 15_000 });
}

/** Notes a miss and goes on, so one run shows everything that stays behind. */
const softly = expect.configure({ soft: true });
const softPoll = (read: () => number, message: string) => softly.poll(read, { timeout: SERVER_TIME, message });

test.beforeEach(() => {
	test.skip(process.env.OPENMATES_CI_ISOLATED !== '1', 'Counts rows in the disposable database of isolated CI');
});

// contract-test: direct surface=gui.web assertions=storage.deletion.global-authoritative
test('deleted messages and then their chat are gone from the server and every device', async ({ page, browser }: any, testInfo: any) => {
	const account = getTestAccount();
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	test.setTimeout(600_000);
	const watch = observer(page, testInfo);
	let second: any;
	try {
		await loginToTestAccount(page, log);
		const { chatId, answers } = await chatWithTwoAnswers(page);
		await watch.look('1-before', chatId);

		await deleteMessage(page, answers[0]);
		await softPoll(() => left(chatId).messages, 'the first deleted answer leaves the server').toBe(3);
		await watch.look('2-first-answer-deleted', chatId);

		await deleteMessage(page, answers[1]);
		await watch.look('3-second-answer-deleted-at-once', chatId);
		await softPoll(() => left(chatId).messages, 'the second deleted answer leaves the server').toBe(2);
		await softPoll(() => left(chatId).embeds, 'what belonged to the answers is gone').toBe(0);
		await watch.look('4-second-answer-deleted-later', chatId);

		await page.reload({ waitUntil: 'domcontentloaded' });
		await waitForChatReady(page, log);
		await openChatAfterContextSync(page, chatId, testInfo);
		await expect.soft(page.getByTestId('message-assistant')).toHaveCount(0, { timeout: 15_000 });
		await watch.look('5-after-reload', chatId);

		second = await createIsolatedBrowserContext(browser, declareTestState({ browserStorage: 'fresh', account: 'same account, second device',
			chat: 'the chat with deleted answers', notifications: 'default', securityReminders: 'default' }), { baseURL: new URL(page.url()).origin });
		const other = await second.newPage();
		await loginToTestAccount(other, log);
		await openChatAfterContextSync(other, chatId, testInfo);
		await expect(other.getByTestId('message-user')).toHaveCount(2, { timeout: 30_000 });
		await expect.soft(other.getByTestId('message-assistant')).toHaveCount(0, { timeout: 15_000 });
		await watch.look('6-second-device', chatId, other);

		await deleteActiveChat(page, log);
		await watch.look('7-chat-deleted-at-once', chatId);
		await softPoll(() => left(chatId).chats + left(chatId).messages + left(chatId).embeds, 'the deleted chat leaves the server').toBe(0);
		await watch.look('8-chat-deleted-later', chatId);
		const listed = (target: any) => target.locator(`[data-testid="chat-item-wrapper"][data-chat-id="${chatId}"]`).count();
		for (const [name, target] of [['9-chat-after-reload', page], ['10-chat-on-second-device', other]] as const) {
			await target.reload({ waitUntil: 'domcontentloaded' });
			await waitForChatReady(target, log);
			await waitForContextSyncComplete(target, testInfo);
			const toggle = target.getByTestId('sidebar-toggle');
			if (await toggle.isVisible()) await toggle.click();
			// The list fills some time after it opens: a chat that comes back must be caught, not an empty list.
			await expect(target.getByTestId('chat-item-wrapper').first()).toBeVisible({ timeout: 60_000 });
			const cameBack = await target.locator(`[data-testid="chat-item-wrapper"][data-chat-id="${chatId}"]`).first()
				.waitFor({ state: 'attached', timeout: 15_000 }).then(() => true, () => false);
			softly(cameBack, 'the deleted chat does not come back to the list').toBe(false);
			watch.seen.push({ step: name, chatListed: await listed(target) });
			await watch.look(name, chatId, target);
		}
	} finally {
		await watch.save();
		await second?.close();
	}
});

// contract-test: direct surface=gui.web assertions=storage.deletion.global-authoritative
test('an account with a deleted message is deleted with everything in it', async ({ page }: any, testInfo: any) => {
	const account = getTestAccount(2);
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	test.setTimeout(420_000);
	const watch = observer(page, testInfo);
	try {
		await loginToTestAccount(page, log, undefined, { credentials: account });
		const { chatId, answers } = await chatWithTwoAnswers(page);
		await deleteMessage(page, answers[0]);
		await expect.poll(() => left(chatId).messages, { timeout: SERVER_TIME }).toBe(3);
		const owner = sql(`SELECT hashed_user_id FROM chats WHERE id::text = '${chatId}';`)[0];
		const accountLeft = () => JSON.parse(sql(`SELECT json_build_object(
			'account', (SELECT count(*) FROM directus_users WHERE encode(sha256(id::text::bytea), 'hex') = '${owner}'),
			'canSignIn', (SELECT count(*) FROM directus_users WHERE encode(sha256(id::text::bytea), 'hex') = '${owner}' AND hashed_email IS NOT NULL),
			'keys', (SELECT count(*) FROM encryption_keys WHERE hashed_user_id = '${owner}'),
			'chats', (SELECT count(*) FROM chats WHERE hashed_user_id = '${owner}'),
			'messages', (SELECT count(*) FROM messages WHERE hashed_user_id = '${owner}' OR chat_id::text = '${chatId}'),
			'embeds', (SELECT count(*) FROM embeds WHERE hashed_user_id = '${owner}'));`)[0]);
		watch.seen.push({ step: '1-before', account: accountLeft() });

		// The confirmation dialog needs mail and a second factor; its route queues exactly this task.
		const root = process.env.OPENMATES_CI_SOURCE_ROOT || path.resolve(__dirname, '../../../..');
		const userId = sql(`SELECT id FROM directus_users WHERE encode(sha256(id::text::bytea), 'hex') = '${owner}';`)[0];
		const finished = execFileSync('docker', ['compose', '-f', path.join(root, 'test-results/ci-private/compose.json'), 'exec', '-T',
			'-e', 'OPENMATES_CI_ISOLATED=1', 'api', 'python', '-c', `
import os,sys
assert os.environ['OPENMATES_CI_ISOLATED']=='1'
from backend.core.api.app.tasks.celery_config import app
result=app.send_task(name='delete_user_account',kwargs={'user_id':sys.stdin.read().strip(),'refund_invoices':True},queue='user_init')
print('finished='+str(result.get(timeout=180)))
`], { cwd: root, input: userId, encoding: 'utf8', timeout: 200_000 }).trim().split('\n').at(-1);
		watch.seen.push({ step: '2-after', finished, account: accountLeft(), chat: left(chatId) });
		log('account', watch.seen.at(-1) as Record<string, unknown>);
		await testInfo.attach('account-after', { body: await page.screenshot(), contentType: 'image/png' });
		expect.soft(finished).toBe('finished=True');
		expect(accountLeft()).toEqual({ account: 0, canSignIn: 0, keys: 0, chats: 0, messages: 0, embeds: 0 });
	} finally {
		await watch.save();
	}
});
