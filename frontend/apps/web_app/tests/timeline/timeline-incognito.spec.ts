/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * An Incognito chat on the timeline exists only in its browser tab. A question is asked with Incognito
 * on: its card stands on the timeline, opens, shows the answer and takes a second question. Nothing of
 * it is found in the saved data of the browser, and the same account sees no such chat on another device.
 */
export {};
import type { Browser, Page, WebSocketRoute } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { createIsolatedBrowserContext, declareTestState } = require('../helpers/chat-test-helpers');
const { attachShot } = require('./helpers/shoot-state');
const { expectBrowserDraftTransportOffline, installOfflineWebSocketControl } = require('../helpers/cross-client-draft-sync');

const { email, password, otpKey } = getTestAccount();
const WORDS = 'Hello from incognito';
const SECOND = 'Second quiet question';
const THIRD = 'Third question in a tunnel';
const LOST = 'Question on a dead line';

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
}

const cardIds = (page: Page): Promise<string[]> =>
	page.getByTestId('tl-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card-id') ?? ''));

/** The app has started and is connected: a cut is meant to hit a running app. */
async function appConnected(page: Page): Promise<void> {
	await expect
		.poll(
			() =>
				page.evaluate(async () => {
					const state = (window as unknown as { __openmatesE2EChatConnectionState?: () => Promise<{ websocketConnected: boolean }> }).__openmatesE2EChatConnectionState;
					return state ? (await state()).websocketConnected : false;
				}),
			{ timeout: 60_000 }
		)
		.toBe(true);
}

async function say(page: Page, words: string): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
}

/** Every console line, of any time, that holds the words of the chat: where it says them, with the words themselves left in. */
async function watchConsole(page: Page): Promise<string[]> {
	const lines: string[] = [];
	await page.exposeFunction('noteConsoleLine', (line: string) => void lines.push(line));
	await page.addInitScript(
		(words) => {
			for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
				const print = window.console[level].bind(console);
				window.console[level] = (...args: unknown[]) => {
					print(...args);
					const text = args
						.map((arg) => {
							if (typeof arg === 'string') return arg;
							if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
							try {
								return JSON.stringify(arg) ?? '';
							} catch {
								return '';
							}
						})
						.join(' ');
					const at = words.map((one) => text.indexOf(one)).find((place) => place >= 0);
					if (at === undefined) return;
					const note = (window as unknown as { noteConsoleLine: (line: string) => void }).noteConsoleLine;
					note(`${level}: ${text.slice(0, 90)} ... ${text.slice(Math.max(0, at - 60), at + 24)}`);
				};
			}
		},
		[WORDS, SECOND, THIRD, LOST]
	);
	return lines;
}

/** Where anything of the chat stands in what this browser keeps beyond the tab: its id, the hash of it, or its words. */
async function savedTraces(page: Page, chatId: string): Promise<string[]> {
	return page.evaluate(
		async ({ id, words }) => {
			const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
			const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
			const marks: [string, string][] = [['id', id], ['hash', hash], ...words.map((one) => ['words', one] as [string, string])];
			const found: string[] = [];
			const look = (place: string, value: unknown): void => {
				const text = JSON.stringify(value) ?? '';
				for (const [name, mark] of marks) if (text.includes(mark)) found.push(`${place}: ${name}`);
			};
			for (const key of Object.keys(localStorage)) look(`localStorage ${key}`, [key, localStorage.getItem(key)]);
			const answer = <T>(request: IDBRequest<T>): Promise<T> =>
				new Promise((resolve, reject) => {
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
			for (const { name } of await indexedDB.databases()) {
				if (!name) continue;
				const db = await answer(indexedDB.open(name));
				for (const store of db.objectStoreNames) {
					const at = db.transaction(store).objectStore(store);
					const [keys, rows] = await Promise.all([answer(at.getAllKeys()), answer(at.getAll())]);
					look(`${name}/${store}`, [keys, rows]);
				}
				db.close();
			}
			return [...new Set(found)];
		},
		{ id: chatId, words: [WORDS, SECOND, THIRD, LOST] }
	);
}

test.describe.configure({ retries: 0 });

// contract-test: supporting surface=gui.web assertions=incognito-chats.storage.tab-only,incognito-chats.actions.nothing-kept,incognito-chats.send.refused-session,incognito-chats.send.waiting-connection,incognito-chats.send.no-sign,incognito-chats.mode.promise-kept
test('timeline: an Incognito chat stands, opens and answers, and is saved nowhere', async ({ page, browser }: { page: Page; browser: Browser }) => {
	test.setTimeout(660_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	await loginToTestAccount(page);
	/** Kinds of messages that carry the chat's id to the server, never their content. */
	const sent = new Set<string>();
	let chatId = '';
	const frames: string[] = [];
	let address = '';
	let line: Awaited<ReturnType<typeof import('../helpers/cross-client-draft-sync').installOfflineWebSocketControl>>;
	/** Kinds of the messages with this chat that went to the server over `line`. */
	const toServer = (): string[] => line.frames.filter((one) => one.direction === 'sent' && (one.chatId === chatId || one.text.includes(chatId))).map((one) => one.type ?? '');
	page.on('websocket', (socket) => {
		if (socket.url().includes('/v1/ws')) address = socket.url();
		socket.on('framesent', ({ payload }) => frames.push(payload.toString()));
	});
	const spoken = await watchConsole(page);
	await openTimeline(page);
	const before = await cardIds(page);

	await test.step('the switch in Settings explains Incognito once and turns it on', async () => {
		await page.goto('/dev/timeline?day=day&theme=light&view=settings');
		const incognito = page.getByTestId('tl-set-incognito');
		await expect(incognito).toHaveAttribute('aria-pressed', 'false', { timeout: 60_000 });
		await incognito.click();
		await page.locator('[data-testid="tl-settings-leaf"][data-route="incognito/info"] .info-footer button').click({ timeout: 30_000 });
		await expect(incognito).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
		await attachShot(page, 'incognito-switch');
	});

	await test.step('a call is not started: it would be saved', async () => {
		await openTimeline(page);
		const started = frames.length;
		await page.getByTestId('tl-mic').click();
		await expect(page.getByTestId('tl-call-line')).toContainText('Turn Incognito off', { timeout: 15_000 });
		await attachShot(page, 'incognito-no-call');
		await expect(page.getByTestId('tl-call-bar')).toBeHidden({ timeout: 15_000 });
		expect(frames.slice(started).filter((frame) => frame.includes('voice_call'))).toEqual([]);
	});

	await test.step('the card stands on the timeline and opens with the answer', async () => {
		await say(page, withMockMarker(WORDS, 'incognito_mode'));
		await expect.poll(async () => (await cardIds(page)).filter((id) => !before.includes(id)).length, { timeout: 60_000 }).toBe(1);
		chatId = (await cardIds(page)).find((id) => !before.includes(id)) ?? '';
		const stored = await page.evaluate(() => sessionStorage.getItem('incognito_chats') ?? '');
		expect(stored, 'the chat is kept in the tab').toContain(chatId);
		await attachShot(page, 'incognito-card');
		if (!(await page.getByTestId('tl-chat-thread').isVisible())) await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click();
		await expect(page.getByTestId('tl-chat-thread')).toContainText(WORDS, { timeout: 30_000 });
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-assistant').first()).toBeVisible({ timeout: 90_000 });
		await attachShot(page, 'incognito-open');
	});

	await test.step('a second question stays in the same chat, also when its connection lost the live session', async () => {
		// Another connection of the same page takes the place for a moment. The first one works on, but the
		// server no longer answers Incognito questions on it: the app opens a new one and asks again.
		await page.evaluate(
			(url) =>
				new Promise<void>((resolve, reject) => {
					const other = new WebSocket(url);
					other.onerror = () => reject(new Error('the second connection was refused'));
					other.onopen = () => setTimeout(() => other.close(1000), 1_000);
					other.onclose = () => setTimeout(resolve, 1_000);
				}),
			address
		);
		await say(page, withMockMarker(SECOND, 'incognito_mode'));
		await expect(page.getByTestId('tl-chat-thread')).toContainText(SECOND, { timeout: 30_000 });
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-assistant')).toHaveCount(2, { timeout: 60_000 });
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-user')).toHaveCount(2);
		const asked = frames.filter((frame) => frame.includes('"chat_message_added"') && frame.includes(`"content":"${SECOND}`));
		console.log(`[incognito] the second question left ${asked.length} time(s)`);
		await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('incognito_chats') ?? '[]').length)).toBe(1);
	});

	await test.step('a question that left on a dead connection says so and is sent again only by a tap', async () => {
		const lines = new Set<WebSocketRoute>();
		const swallowed: string[] = [];
		const arrived: string[] = [];
		let dead = false;
		await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket) => {
			const server = socket.connectToServer();
			lines.add(socket);
			socket.onMessage((raw) => {
				(dead ? swallowed : arrived).push(raw.toString());
				if (!dead) server.send(raw);
			});
		});
		const questions = (list: string[]): number => list.filter((one) => one.includes('"chat_message_added"') && one.includes(LOST)).length;
		await openTimeline(page);
		if (!(await page.getByTestId('tl-chat-thread').isVisible())) await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click();
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-assistant')).toHaveCount(2, { timeout: 60_000 });
		await appConnected(page);
		dead = true;
		await say(page, withMockMarker(LOST, 'incognito_mode'));
		await expect.poll(() => questions(swallowed), { timeout: 30_000 }).toBe(1);
		dead = false;
		await Promise.all([...lines].map((socket) => socket.close({ code: 3001, reason: 'The line was dead' })));
		await expect(page.getByTestId('tl-msg-refused')).toBeVisible({ timeout: 90_000 });
		expect(questions(arrived), 'the app does not send it again by itself').toBe(0);
		await attachShot(page, 'incognito-dead-line');
		await page.getByTestId('tl-msg-refused').click();
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-assistant')).toHaveCount(3, { timeout: 90_000 });
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-user')).toHaveCount(3);
		await expect(page.getByTestId('tl-msg-refused')).toHaveCount(0);
		expect(questions(arrived), 'the tap sends it once').toBe(1);
	});

	await test.step('a question asked without a connection leaves once the connection is back', async () => {
		// The browser's own offline switch leaves an open connection standing, so this one is cut as well.
		// From here on the messages to the server are noted by `line`, no longer by `frames`.
		line = await installOfflineWebSocketControl(page);
		await openTimeline(page);
		if (!(await page.getByTestId('tl-chat-thread').isVisible())) await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click();
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-assistant')).toHaveCount(3, { timeout: 60_000 });
		await appConnected(page);
		await line.setOffline(true);
		await expectBrowserDraftTransportOffline(page);
		const kept = (): Promise<string | undefined> =>
			page.evaluate((words) => {
				const chats = JSON.parse(sessionStorage.getItem('incognito_chat_messages') ?? '{}') as Record<string, { content?: string; status?: string }[]>;
				return Object.values(chats).flat().find((row) => row.content?.startsWith(words))?.status;
			}, THIRD);
		try {
			await say(page, withMockMarker(THIRD, 'incognito_mode'));
			await expect.poll(kept, { timeout: 60_000 }).toBe('waiting_for_internet');
			await attachShot(page, 'incognito-waiting');
		} finally {
			await line.setOffline(false);
		}
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-assistant')).toHaveCount(4, { timeout: 90_000 });
		await expect(page.getByTestId('tl-chat-thread').getByTestId('tl-msg-user')).toHaveCount(4);
		expect(toServer().filter((type) => type === 'chat_message_added').length, 'it left once').toBe(1);
		await attachShot(page, 'incognito-answered-after-waiting');
	});

	await test.step('it is still there after a reload of the tab, and saved nowhere', async () => {
		await openTimeline(page);
		await expect.poll(async () => (await cardIds(page)).includes(chatId), { timeout: 60_000 }).toBe(true);
		for (const frame of frames) if (frame.includes(chatId)) sent.add(String((JSON.parse(frame) as { type?: string }).type));
		for (const type of toServer()) sent.add(type);
		console.log(`[incognito] messages that carry the chat to the server: ${[...sent].join(', ')}`);
		// The queue of console lines exists for admins and on development servers only. A line may name an id;
		// whether one holds words is judged at the end for all lines, not only for those that wait here now.
		const traces = await savedTraces(page, chatId);
		expect(traces.filter((one) => !one.startsWith('openmates_admin_client_log_queue/pending_entries:'))).toEqual([]);
	});

	await test.step('another device of the same account does not know it', async () => {
		const context = await createIsolatedBrowserContext(
			browser,
			declareTestState({
				auth: 'fresh login with the same test account',
				browserStorage: 'fresh',
				account: 'disposable isolated test account',
				chat: 'none',
				notifications: 'none',
				securityReminders: 'none'
			}),
			{ viewport: { width: 390, height: 844 } }
		);
		const other: Page = await context.newPage();
		await loginToTestAccount(other);
		await openTimeline(other);
		await expect(other.getByTestId('tl-timeline')).toHaveAttribute('data-ready', 'true', { timeout: 60_000 });
		expect(await cardIds(other)).not.toContain(chatId);
		expect(await savedTraces(other, chatId)).toEqual([]);
		await context.close();
	});

	await test.step('its menu offers only what works for it, and deleting removes it from the tab alone', async () => {
		if (!(await page.getByTestId('tl-chat-thread').isVisible())) await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click();
		await expect(page.getByTestId('tl-msg-copy').first()).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId('tl-msg-bookmark')).toHaveCount(0);
		await expect(page.getByTestId('tl-msg-share')).toHaveCount(0);
		await page.getByTestId('tl-more').click();
		await expect(page.getByTestId('tl-card-menu')).toBeVisible();
		for (const entry of ['rename', 'share', 'move']) await expect(page.getByTestId(`tl-menu-${entry}`)).toHaveCount(0);
		await attachShot(page, 'incognito-menu');
		const already = toServer().length;
		page.once('dialog', (dialog) => void dialog.accept());
		await page.getByTestId('tl-menu-delete').click();
		await expect.poll(async () => (await cardIds(page)).includes(chatId), { timeout: 30_000 }).toBe(false);
		await openTimeline(page);
		await expect(page.getByTestId('tl-timeline')).toHaveAttribute('data-ready', 'true', { timeout: 60_000 });
		expect(await cardIds(page)).not.toContain(chatId);
		expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain(chatId);
		const told = toServer().slice(already);
		expect(told.filter((type) => type.includes('delete')), 'the server is not asked to delete it').toEqual([]);
	});

	await test.step('turning Incognito off deletes the chats of the tab', async () => {
		await say(page, withMockMarker(WORDS, 'incognito_mode'));
		await expect.poll(() => page.evaluate((words) => (sessionStorage.getItem('incognito_chat_messages') ?? '').includes(words), WORDS), { timeout: 60_000 }).toBe(true);
		await page.goto('/dev/timeline?day=day&theme=light&view=settings');
		await page.getByTestId('tl-set-incognito').click({ timeout: 60_000 });
		await expect(page.getByTestId('tl-set-incognito')).toHaveAttribute('aria-pressed', 'false');
		await expect.poll(() => page.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain(WORDS);
	});

	await test.step('no console line ever held its words', async () => {
		for (const line of new Set(spoken)) console.log(`[incognito] a console line holds words: ${line}`);
		expect([...new Set(spoken)]).toEqual([]);
	});
});
