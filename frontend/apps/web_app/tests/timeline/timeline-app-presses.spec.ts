/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * Presses on shared app parts inside an opened chat of the timeline, which the page around them has
 * to answer: "..." on a result, preventing a focus mode, a suggested follow-up pressed twice, links
 * to a chat, a project and a page of Settings, and the question about the output of a program.
 * Also here: an answer raises no notice while its chat is in view.
 * Stored chats come from a client; only the focus mode asks, with a recorded answer.
 */
export {};
import type { Browser, Locator, Page, TestInfo } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { runWorkflowCliJson } = require('../helpers/workflow-cli-e2e-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { LAPTOP, signedInDevice } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();
const CODE = 'const hours = [7, 8, 6];\nconsole.log(hours.reduce((sum, day) => sum + day, 0));\n';
const CAREER = 'I have been stuck in my career for years and need help deciding what to do next. Can you help me?';

test.describe.configure({ retries: 0 });

type Frame = { type: string; payload: Record<string, unknown> };

/** Everything the page says to the server and hears from it, from the first connection on. */
function listen(page: Page): { sent: Frame[]; heard: Frame[] } {
	const frames: { sent: Frame[]; heard: Frame[] } = { sent: [], heard: [] };
	const keep = (list: Frame[]) => ({ payload }: { payload: string | Buffer }) => {
		try {
			list.push(JSON.parse(String(payload)));
		} catch {
			// Binary frames and heartbeats are no messages of the app.
		}
	};
	page.on('websocket', (socket) => {
		socket.on('framesent', keep(frames.sent));
		socket.on('framereceived', keep(frames.heard));
	});
	return frames;
}
const about = (list: Frame[], type: string, chatId: string): Frame[] => list.filter((f) => f.type === type && f.payload?.chat_id === chatId);

function chatOf(title: string, question: string, answer: string, more: Partial<FinishedChat> = {}): FinishedChat {
	return { id: randomUUID(), title, question, answer, icon: 'book-open', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - 600, embeds: [], ...more };
}

/** A chat whose answer is code: `hours.js`, and with `second` another file after it. */
function codeChat(second = false): FinishedChat {
	const fence = '`'.repeat(3);
	const files = [{ id: randomUUID(), filename: 'hours.js', code: CODE }, ...(second ? [{ id: randomUUID(), filename: 'days.js', code: 'console.log(7);\n' }] : [])];
	const written = files.map(({ id }) => `${fence}json\n${JSON.stringify({ type: 'code', embed_id: id })}\n${fence}`).join('\n\n');
	return chatOf('Hours of the week', 'Can you add up my hours?', `${written}\n\nThis adds them up.`, {
		embeds: files.map(({ id, filename, code }) => ({ id, type: 'code', appId: 'code', skillId: 'code', content: { type: 'code', app_id: 'code', skill_id: 'code', code, language: 'javascript', filename, line_count: code.split('\n').length - 1, status: 'finished' } }))
	});
}

async function signIn(page: Page): Promise<void> {
	skipWithoutCredentials(test, email, password, otpKey);
	page.on('pageerror', (error) => console.log(`[page error] ${String(error).slice(0, 300)}`));
	await page.setViewportSize({ width: 1280, height: 800 });
	await loginToTestAccount(page);
}

async function store(page: Page, chats: FinishedChat[], afterwards?: (apiUrl: string, home: string) => Promise<void>): Promise<void> {
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, chats, afterwards);
	await helper.close();
}

async function openChat(page: Page, chatId: string): Promise<void> {
	await page.goto(`/dev/timeline?day=day&card=${chatId}&mode=chat`);
	await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chatId, { timeout: 90_000 });
	await expect(page.getByTestId('tl-msg-assistant').first()).toBeVisible({ timeout: 90_000 });
	await settled(page);
}

/** The answer is through and its picture is made; plain sentences have none. The chat may still scroll by itself: an open menu has to stay then. */
async function atRest(page: Page, answer: 'pictured' | 'sentences' = 'pictured'): Promise<void> {
	await expect(page.getByTestId('tl-chat-working')).toBeHidden({ timeout: 90_000 });
	const made = page.getByTestId('tl-chat-picture');
	if (answer === 'pictured') return expect(made).toHaveAttribute('data-made', /.+/, { timeout: 60_000 });
	await expect(page.getByTestId('tl-msg-copy'), 'the answer has ended').toBeVisible({ timeout: 60_000 });
	await expect(made, 'no picture above plain sentences').toHaveCount(0, { timeout: 60_000 });
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

/** The active focus mode this device stores for a chat, still encrypted; null when none is. */
async function activeFocus(page: Page, chatId: string): Promise<string | null> {
	return page.evaluate(
		(id) =>
			new Promise<string | null>((resolve, reject) => {
				const opened = indexedDB.open('chats_db');
				opened.onerror = () => reject(opened.error);
				opened.onsuccess = () => {
					const db = opened.result;
					const read = db.transaction('chats', 'readonly').objectStore('chats').get(id);
					read.onerror = () => reject(read.error);
					read.onsuccess = () => {
						db.close();
						if (!read.result) reject(new Error('the chat is not stored on this device'));
						else resolve(read.result.encrypted_active_focus_id || null);
					};
				};
			}),
		chatId
	);
}

// contract-test: tooling
test('timeline: "..." on a result opens its menu, and every entry does what it says', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	await signIn(page);
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
	// The newest result is the picture above the answer; the one before it stays in the words, with its menu.
	const chat = codeChat(true);
	await store(page, [chat]);
	await openChat(page, chat.id);
	await atRest(page);

	const preview = page.getByTestId('tl-msg-assistant').locator(`[data-embed-id="${chat.embeds[0].id}"]`).first();
	// playwright-determinism: allow -- the current app's menu has no test id, and it stays as it is.
	const menu = page.locator('.menu-container.show');
	const openMenu = async (): Promise<void> => {
		await preview.scrollIntoViewIfNeeded();
		await atRest(page);
		await preview.hover();
		await preview.getByTestId('result-preview-more').click();
		await expect(menu).toBeVisible();
	};
	await test.step('Escape closes only the menu', async () => {
		await openMenu();
		await picture(page, testInfo, 'result-menu-light');
		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-mode', 'chat');
	});
	await test.step('it stays when the chat scrolls by itself, and closes when the person scrolls', async () => {
		await openMenu();
		const thread = page.getByTestId('tl-chat-thread');
		const moved = await thread.evaluate(async (el: HTMLElement) => {
			const before = el.scrollTop;
			el.scrollTop = before > 20 ? before - 20 : before + 20;
			await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
			return el.scrollTop !== before;
		});
		expect(moved, 'the chat did scroll').toBe(true);
		await expect(menu).toBeVisible();
		await thread.hover({ position: { x: 20, y: 200 } });
		await page.mouse.wheel(0, -60);
		await page.mouse.wheel(0, 60);
		await expect(menu).toHaveCount(0);
	});
	await test.step('the menu is dark in the dark timeline', async () => {
		await page.emulateMedia({ colorScheme: 'dark' });
		await expect(page.getByTestId('tl-ready')).toHaveClass(/dark/);
		await openMenu();
		await picture(page, testInfo, 'result-menu-dark');
		await page.keyboard.press('Escape');
		await page.emulateMedia({ colorScheme: 'light' });
	});
	await test.step('Copy', async () => {
		await openMenu();
		await menu.getByRole('button', { name: 'Copy', exact: true }).click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
		await expect(menu).toHaveCount(0);
	});
	await test.step('Download', async () => {
		await openMenu();
		const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), menu.getByRole('button', { name: 'Download', exact: true }).click()]);
		expect(file.suggestedFilename()).toMatch(/hours.*\.js$/);
		expect(await readFile(await file.path(), 'utf8')).toContain('hours.reduce');
	});
	await test.step('View', async () => {
		await openMenu();
		await menu.getByRole('button', { name: 'View', exact: true }).click();
		await expect(page.getByTestId('tl-embed-full').getByTestId('tl-full-title')).toHaveText(/hours\.js/, { timeout: 30_000 });
	});
});

// contract-test: tooling
test('timeline: preventing a focus mode reaches the server, and the mode is off afterwards', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	const { sent, heard } = listen(page);
	await signIn(page);
	await installE2EServerContentOverrideGate(page, 'timeline-app-presses');
	const [left, prevented] = [chatOf('Next step at work', 'Hello', 'Hello, how can I help?'), chatOf('A new direction', 'Hello', 'Hello, how can I help?')];
	await store(page, [left, prevented]);

	const bar = page.getByTestId('tl-msg-assistant').getByTestId('focus-mode-bar').last();
	const ask = async (chatId: string): Promise<void> => {
		await openChat(page, chatId);
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field')).toBeFocused();
		await page.keyboard.insertText(withMockMarker(CAREER, 'focus_career_1'));
		await page.getByTestId('tl-send').click();
		await expect(bar).toBeVisible({ timeout: 60_000 });
	};

	await test.step('left alone, the mode starts by itself; the menu on its card stops it', async () => {
		await ask(left.id);
		await expect.poll(() => activeFocus(page, left.id), { timeout: 60_000, message: 'the focus mode started' }).not.toBeNull();
		await expect(bar).toHaveClass(/activated/, { timeout: 30_000 });
		await expect(page.getByTestId('tl-msg-assistant').last()).toContainText(/holding you back/i, { timeout: 90_000 });
		await bar.scrollIntoViewIfNeeded();
		await atRest(page, 'sentences');
		await bar.click();
		await expect(page.getByTestId('focus-mode-context-menu')).toBeVisible();
		await picture(page, testInfo, 'focus-menu');
		await page.getByTestId('focus-context-stop').click({ timeout: 15_000 });
		await expect.poll(() => about(sent, 'chat_focus_mode_deactivate', left.id).length, { timeout: 30_000 }).toBe(1);
		await expect.poll(() => activeFocus(page, left.id), { timeout: 30_000 }).toBeNull();
	});

	await test.step('prevented, it never starts', async () => {
		await ask(prevented.id);
		// The card counts down once the server says that the mode is about to start; only then can it be prevented.
		await expect(bar, 'the countdown is shown').toHaveClass(/counting/, { timeout: 4_000 });
		// Not picture(): the bar moves for the whole countdown, so waiting for rest would miss it.
		const countdown = await page.screenshot();
		await bar.click();
		await testInfo.attach('focus-countdown.png', { body: countdown, contentType: 'image/png' });
		await expect.poll(() => about(sent, 'focus_mode_rejected', prevented.id).length, { timeout: 15_000, message: 'the rejection was sent' }).toBe(1);
		await expect.poll(() => about(heard, 'focus_mode_rejected_ack', prevented.id).length, { timeout: 30_000, message: 'the server confirmed it' }).toBe(1);
		const [ack] = about(heard, 'focus_mode_rejected_ack', prevented.id);
		const inTime = ack.payload.caught_before_activation === true;
		console.log(`[focus] rejected before the server's own start: ${inTime}`);
		expect(ack.payload.status).toBe('rejected');
		await picture(page, testInfo, 'focus-prevented');
		// The answer that follows ends the turn: nothing is left that could still start the mode.
		await expect(page.getByTestId('tl-msg-assistant').last()).toContainText(/holding you back/i, { timeout: 90_000 });
		// Its first words are not its end: the next visit is a visit after the turn, so the whole answer is stored first.
		await expect
			.poll(() => about(heard.slice(heard.indexOf(ack)), 'ai_response_storage_confirmed', prevented.id).length, { timeout: 60_000, message: 'the answer is stored' })
			.toBeGreaterThan(0);
		expect(await activeFocus(page, prevented.id)).toBeNull();
	});

	await test.step('and it is still off on the next visit', async () => {
		await openChat(page, prevented.id);
		await expect(page.getByTestId('tl-msg-assistant').last()).toContainText(/holding you back/i, { timeout: 60_000 });
		expect(await activeFocus(page, prevented.id)).toBeNull();
	});
});

// contract-test: tooling
test('timeline: a suggested follow-up pressed twice is sent once', async ({ page: first, browser }: { page: Page; browser: Browser }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	await signIn(first);
	const words = 'Say it in one sentence';
	// Longer than the screen, so that the chat can stand away from its end.
	const answer = ['The capital of Germany is Berlin.', ...Array.from({ length: 14 }, (_, i) => `Berlin fact ${i + 1}: the city has many parks, lakes and museums, and each district has a centre of its own.`)].join('\n\n');
	const chat = chatOf('Capital of Germany', 'What is the capital of Germany?', answer, { followUps: [words, 'Give me an example'] });
	await store(first, [chat]);
	// Suggestions are stored after the chat itself; a new device gets both together.
	const { context, page }: { context: { close(): Promise<void> }; page: Page } = await signedInDevice(browser, LAPTOP);
	const { sent } = listen(page);
	await openChat(page, chat.id);

	const suggestion: Locator = page.getByTestId('tl-follow-up').filter({ hasText: words });
	await expect(suggestion).toBeVisible({ timeout: 60_000 });
	const asked = page.getByTestId('tl-msg-user').filter({ hasText: words });
	/** The questions the device asked the server with these words; a repeated try keeps its turn. */
	const turns = (): number =>
		new Set(
			sent
				.filter((f) => /^chat_turn_(admit|preflight)$/.test(f.type) && JSON.stringify(f.payload.inference_request ?? '').includes(words))
				.map((f) => f.payload.turn_id)
		).size;
	// Looks at every drawn frame: what belongs to the answer before must never stand below the new question.
	await page.evaluate(() => {
		const seen = { asked: 0, wrong: 0 };
		(window as unknown as { __order: typeof seen }).__order = seen;
		const all = (id: string): Element[] => [...document.querySelectorAll(`[data-testid="${id}"]`)];
		const look = (): void => {
			const question = all('tl-msg-user')[1];
			if (question && all('tl-msg-assistant').length < 2) {
				seen.asked += 1;
				if (all('tl-msg-copy').length + all('tl-follow-up').length > 0) seen.wrong += 1;
			}
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});
	// The chat stands further up, as after reading there: the words then arrive below what is seen.
	await page.getByTestId('tl-msg-assistant').hover();
	await page.mouse.wheel(0, -500);
	await expect(suggestion, 'the end of the chat is out of sight').not.toBeInViewport();
	// Both presses before the page can draw anything, as a quick double tap does.
	await suggestion.evaluate((button: HTMLButtonElement) => {
		button.click();
		button.click();
	});
	// The question leaves only after the privacy check; its words stand in the chat at once.
	const pressed = page.getByTestId('tl-msg-pressed').filter({ hasText: words });
	await expect(pressed.or(asked), 'the press shows at once').toBeVisible({ timeout: 1_000 });
	await expect(pressed.or(asked), 'and can be seen, not only further down').toBeInViewport({ ratio: 0.9, timeout: 1_000 });
	await expect(page.getByTestId('tl-follow-up'), 'the suggestions are gone at once').toHaveCount(0, { timeout: 1_000 });
	await picture(page, testInfo, 'follow-up-pressed');
	await expect(asked).toHaveCount(1, { timeout: 30_000 });
	await expect(pressed, 'the question stands only once').toHaveCount(0);
	await expect.poll(turns, { timeout: 60_000, message: 'it is sent to the server' }).toBe(1);
	// The turn has ended, with whatever the test server says: no real model answers here.
	await expect(page.getByTestId('tl-msg-assistant'), 'the turn has ended').toHaveCount(2, { timeout: 90_000 });
	await picture(page, testInfo, 'follow-up-once');
	await expect(asked).toHaveCount(1);
	expect(turns(), 'and only once').toBe(1);
	const order = await page.evaluate(() => (window as unknown as { __order: { asked: number; wrong: number } }).__order);
	expect(order.asked, 'the question was seen before its answer').toBeGreaterThan(0);
	expect(order.wrong, 'the buttons and suggestions of the answer before are gone').toBe(0);
	// The shade behind a sheet reaches the lower edge, also behind the three buttons.
	await page.getByTestId('tl-msg-bad').click();
	await expect(page.getByTestId('tl-report-sheet')).toBeVisible();
	const [veil, height] = [await page.getByTestId('tl-report-veil').boundingBox(), await page.evaluate(() => window.innerHeight)];
	expect(veil && veil.y === 0 && Math.abs(veil.height - height) <= 1, 'the shade covers the whole window').toBe(true);
	const onTop = await page.getByTestId('tl-type').evaluate((button: HTMLElement) => {
		const box = button.getBoundingClientRect();
		return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.getAttribute('data-testid');
	});
	expect(onTop, 'the shade lies over the buttons, a tap there closes the sheet').toBe('tl-report-veil');
	await picture(page, testInfo, 'report-shade');
	await page.getByTestId('tl-report-close').click();
	await openChat(page, chat.id);
	await expect(asked, 'and it is stored once').toHaveCount(1);
	await context.close();
});

// contract-test: tooling
test('timeline: links in an answer open the chat, the project and the page of Settings', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	await signIn(page);
	const other = chatOf('Lamps for the kitchen', 'Which lamps fit?', 'Three small lamps above the table.');
	let project = '';
	await store(page, [other], async (apiUrl, home) => {
		const args = ['projects', 'create', 'Kitchen renovation', '--write-policy', 'always_ask', '--personal'];
		const made = await runWorkflowCliJson(apiUrl, home, args, 'project', 90_000);
		project = made.project?.project_id ?? made.project?.id ?? made.project_id ?? made.id;
	});
	expect(project).toBeTruthy();
	const chat = chatOf(
		'Where things are',
		'Where did we write that down?',
		`It is in [our talk about lamps](/#chat-id=${other.id}), in [your project](/#project-id=${project}) and in [the look of the app](/#settings/interface/font).`
	);
	await store(page, [chat]);

	const link = (words: string): Locator => page.getByTestId('tl-msg-assistant').locator('a', { hasText: words });
	const press = async (words: string): Promise<void> => {
		await openChat(page, chat.id);
		await link(words).click();
	};
	await press('our talk about lamps');
	await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', other.id, { timeout: 30_000 });
	expect(new URL(page.url()).hash).toBe('');

	await press('your project');
	await expect(page.getByTestId('tl-project')).toContainText('Kitchen renovation', { timeout: 30_000 });
	await picture(page, testInfo, 'link-project');

	await press('the look of the app');
	await expect(page.getByTestId('tl-settings-page').and(page.locator('[data-page="interface"]'))).toBeVisible({ timeout: 30_000 });
	await picture(page, testInfo, 'link-settings');
	// The links lead to the main address, and that is the timeline.
	expect(new URL(page.url()).pathname).toBe('/');
	await expect(page.getByTestId('tl-ready'), 'it stays in the timeline').toBeVisible();
});

// contract-test: tooling
test('timeline: a question about the output of a program puts the output into the field', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	await signIn(page);
	const chat = codeChat();
	await store(page, [chat]);
	await openChat(page, chat.id);
	// The only result of an answer is the picture above it; a press there opens it.
	await atRest(page);
	await page.getByTestId('tl-chat-picture').click();
	const full = page.getByTestId('tl-embed-full');
	await expect(full.getByTestId('tl-full-title')).toHaveText(/hours\.js/, { timeout: 30_000 });
	// The output of an earlier run arrives as its own record, not inside the code.
	await page.evaluate(
		([embedId, chatId]) => {
			const now = Date.now();
			const detail = { id: crypto.randomUUID(), embed_id: embedId, chat_id: chatId, output: '21\n', status: 'finished', events: [{ kind: 'stdout', text: '21\n', timestamp: now / 1000 }], saved_at: now, created_at: Math.floor(now / 1000) };
			window.dispatchEvent(new CustomEvent('codeRunOutputSynced', { detail }));
		},
		[chat.embeds[0].id, chat.id]
	);
	// The common frame hides the coloured banner this button stands in, so it is pressed from here.
	await full.getByTestId('embed-run-button').dispatchEvent('click');
	await expect(full.getByTestId('code-run-output')).toContainText('21', { timeout: 30_000 });
	await picture(page, testInfo, 'run-output');
	await full.getByTestId('code-run-action-ask-followup').click();

	const field = page.getByTestId('tl-field');
	await expect(field).toBeFocused({ timeout: 15_000 });
	await expect(field.locator('[data-att]')).toHaveCount(1);
	await expect(field).toContainText('run-output.txt');
	await expect(page.getByTestId('tl-msg-user'), 'nothing is sent by itself').toHaveCount(1);
	await picture(page, testInfo, 'run-output-in-field');
});

// contract-test: tooling
test('timeline: an answer raises no notice while its chat is in view', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	await signIn(page);
	await installE2EServerContentOverrideGate(page, 'timeline-app-presses');
	const chat = chatOf('Capital of Italy', 'What is the capital of Italy?', 'The capital of Italy is Rome.');
	await store(page, [chat]);
	const stack = page.getByTestId('notification-stack');
	const notify = async (...notices: Record<string, unknown>[]): Promise<void> => {
		await page.waitForFunction(() => sessionStorage.getItem('openmates_e2e_notification_stack_ready') === 'true');
		await page.evaluate((notifications) => window.dispatchEvent(new CustomEvent('openmates:e2e:add-notifications', { detail: { notifications } })), notices);
	};
	const answer = (chatId: string, message: string): Record<string, unknown> => ({ type: 'chat_message', chatId, chatTitle: 'New message', title: 'New message', message });
	/** Of three notices only the one about the chat in view is missing. */
	const onlyOthers = async (place: string): Promise<void> => {
		await notify(answer(chat.id, `Rome, ${place}`), answer(randomUUID(), `Madrid, ${place}`), { type: 'error', chatId: chat.id, message: `Not saved, ${place}` });
		await expect(stack.getByText(`Not saved, ${place}`)).toBeVisible();
		await expect(stack.getByText(`Madrid, ${place}`)).toHaveCount(1);
		await expect(stack.getByText(`Rome, ${place}`)).toHaveCount(0);
		await picture(page, testInfo, `notices-${place}`);
		// Only the front notice of the deck can be read; the other chat's comes forward when it goes.
		await stack.getByTestId('notification-dismiss').click();
		await expect(stack.getByText(`Madrid, ${place}`)).toBeVisible();
	};
	const card = page.getByTestId('tl-card').and(page.locator(`[data-card-id="${chat.id}"]`));
	/** The timeline opens at Now; a finished chat above it is scrolled to, as a person does. */
	const lookAt = async (): Promise<void> => {
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		await card.scrollIntoViewIfNeeded({ timeout: 90_000 });
		await expect(card).toBeInViewport({ ratio: 0.6 });
	};

	for (const [device, width, height] of [['phone', 390, 844], ['tablet', 820, 1180], ['laptop', 1280, 800]] as const) {
		await test.step(`only the notice about the chat in view is missing: ${device}`, async () => {
			await page.setViewportSize({ width, height });
			await page.goto('/dev/timeline?day=day');
			await lookAt();
			await onlyOthers(`timeline-${device}`);
			await openChat(page, chat.id);
			await onlyOthers(`chat-${device}`);
		});
	}

	await test.step('a notice goes when its chat comes into view', async () => {
		await page.goto('/dev/timeline?day=day&view=tasks');
		await expect(page.getByTestId('tl-tasks')).toBeVisible({ timeout: 90_000 });
		await notify(answer(chat.id, 'Rome, from the tasks'));
		await expect(stack.getByText('Rome, from the tasks')).toBeVisible();
		await page.getByTestId('tl-menu').click();
		await page.getByTestId('tl-view-timeline').click();
		await lookAt();
		await expect(stack.getByText('Rome, from the tasks')).toHaveCount(0);
	});
});
