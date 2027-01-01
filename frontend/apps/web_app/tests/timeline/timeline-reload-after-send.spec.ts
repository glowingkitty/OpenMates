/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A question is never lost because the page was loaded again right after sending. The person types
 * on the timeline, sends, and reloads the moment the new card stands there, before the server has
 * said that it has the question. Afterwards the same card is there again: being answered or
 * answered, or it says "Not sent yet". The question goes out once and gets one answer.
 * The same holds when the connection is cut in that moment, before the question reached the server or
 * before its confirmation came back. The model's words are prepared; sending, storing, reloading, sending again,
 * answering and charging are real, so every question must end with exactly one answer and one charge.
 */
export {};
import type { Page, TestInfo, WebSocket, WebSocketRoute } from '@playwright/test';
import type { QuestionFrame } from '../helpers/timeline-question-frames';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withLiveMockMarker, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { watchQuestionFrames, asked, repliesTo } = require('../helpers/timeline-question-frames');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const { email, password, otpKey } = getTestAccount();
/** Known to the prepared model reply of the group `diagram_html_web`: it runs through the whole pipeline and is charged. */
const QUESTION =
	'Discuss the architecture of a planner, researcher and implementation worker. Answer in prose only, without a visual. DIAGRAM_HTML_E2E:architecture_prose';
const ASKED = 'Discuss the architecture of a planner';
const ANSWER = 'the implementation worker owns a bounded task';
/** The server takes it only in its own field of the frame, for a test account in the isolated run. */
const PREPARED = withLiveMockMarker('', 'diagram_html_web').trim();
const API_URL = process.env.PLAYWRIGHT_TEST_API_URL?.replace(/\/$/, '');
/** A second answer would be charged soon after the first one. */
const LATE_CHARGE_MS = 15_000;
const ANSWERED_MS = 90_000;
/** After a cut the page repeats an unconfirmed question once a minute, and the first repeat may still miss. */
const REPEATED_MS = 200_000;
const NOT_SENT = 'Not sent yet';

type Frame = { type?: string; payload?: Record<string, unknown> };

function read(frame: string | Buffer): Frame {
	try {
		return JSON.parse(frame.toString()) as Frame;
	} catch {
		// Heartbeats are no messages of the app.
		return {};
	}
}

/** The same frame, with the prepared reply asked for where the question goes to the model. */
function prepared(frame: string | Buffer): string | Buffer {
	const message = read(frame);
	const payload = message.payload;
	if (!PREPARED || !payload) return frame;
	const inner = payload.preflight as Record<string, unknown> | undefined;
	const request = (payload.inference_request ?? inner?.inference_request) as Record<string, unknown> | undefined;
	if (request) request.test_mock_marker = PREPARED;
	else if (message.type === 'chat_message_added') payload.test_mock_marker = PREPARED;
	else return frame;
	return JSON.stringify(message);
}

/** The answers the server starts, by chat; over all connections, so also those after the reload. */
function answersStarted(page: Page): Map<string, Set<string>> {
	const started = new Map<string, Set<string>>();
	page.on('websocket', (socket: WebSocket) => {
		socket.on('framereceived', ({ payload: frame }) => {
			const { type, payload } = read(frame);
			if (type !== 'ai_task_initiated') return;
			const chat = String(payload?.chat_id);
			started.set(chat, (started.get(chat) ?? new Set()).add(String(payload?.ai_task_id)));
		});
	});
	return started;
}

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
}

const cardIds = (page: Page): Promise<string[]> =>
	page.getByTestId('tl-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card-id') ?? ''));

const cardOf = (page: Page, id: string) => page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();

/** Sends the question and gives the id of its card as soon as that stands on the timeline. */
async function sendUntilCard(page: Page, question = QUESTION): Promise<string> {
	const before = await cardIds(page);
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(question);
	await page.getByTestId('tl-send').click();
	const card = await page.waitForFunction(
		(known: string[]) =>
			[...document.querySelectorAll('[data-testid="tl-card"]')]
				.map((one) => one.getAttribute('data-card-id'))
				.find((id) => !!id && !known.includes(id)),
		before,
		{ timeout: ANSWERED_MS, polling: 'raf' }
	);
	return String(await card.jsonValue());
}

/** What the account was charged for answers in this chat. */
async function answerCharges(page: Page, chat: string): Promise<number> {
	const response = await page.request.get(`${API_URL}/v1/settings/usage/chat-entries`, { params: { chat_id: chat } });
	expect(response.status()).toBe(200);
	const { entries } = (await response.json()) as { entries: { app_id?: string; skill_id?: string }[] };
	return entries.filter((entry) => entry.app_id === 'ai' && entry.skill_id === 'ask').length;
}

async function chargedOnce(page: Page, chat: string): Promise<void> {
	await expect.poll(() => answerCharges(page, chat), { timeout: 60_000, intervals: [3_000], message: 'the answer was charged' }).toBeGreaterThan(0);
	await page.waitForTimeout(LATE_CHARGE_MS); // playwright-determinism: allow (proves that no second charge arrives later; nothing on the page announces that)
	expect(await answerCharges(page, chat), 'and only once').toBe(1);
}

test.describe.configure({ retries: 0 });

/** What the page warned about and which kinds of frames it exchanged, never their content: a lost answer leaves no other trace. */
const trace: string[] = [];
test.beforeEach(({ page }: { page: Page }) => {
	trace.length = 0;
	const note = (line: string) => trace.push(`${new Date().toISOString().slice(11, 23)} ${line}`);
	page.on('console', (message) => {
		const text = message.text();
		if (['warning', 'error'].includes(message.type()) || text.includes('Recovery')) note(`${message.type()} ${text.slice(0, 300)}`);
	});
	page.on('pageerror', (error) => note(`pageerror ${error.message.slice(0, 300)}`));
	let sockets = 0;
	page.on('websocket', (socket) => {
		const id = (sockets += 1);
		const kind = (way: string) => ({ payload }: { payload: string | Buffer }) => {
			const type = /"type"\s*:\s*"([a-z0-9_]+)"/i.exec(String(payload).slice(0, 400))?.[1];
			if (type && !['ping', 'pong'].includes(type)) note(`socket ${id} ${way} ${type}`);
		};
		note(`socket ${id} opened`);
		socket.on('framesent', kind('sent'));
		socket.on('framereceived', kind('got'));
		socket.on('close', () => note(`socket ${id} closed`));
	});
});
test.afterEach(async () => {
	await test.info().attach('page-trace.txt', { body: trace.join('\n'), contentType: 'text/plain' });
});

// contract-test: tooling
test('timeline: a question is still there when the page is loaded again right after sending', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	const started = answersStarted(page);
	await connect(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-reload-after-send');

	// Twice, because the reload meets the sending at a slightly different moment each time.
	for (const round of ['first', 'second']) {
		await test.step(`${round} question: reloaded as soon as its card stands there`, async () => {
			await openTimeline(page);
			const id = await sendUntilCard(page);
			await openTimeline(page);

			const card = cardOf(page, id);
			await expect(card, 'the card is there again').toBeVisible({ timeout: 60_000 });
			await settled(page);
			await testInfo.attach(`${round}-after-the-reload.png`, { body: await page.screenshot(), contentType: 'image/png' });

			// Either it is answered by itself, or the card says that it was not sent and waits for a tap.
			await expect
				.poll(async () => (await card.getAttribute('data-state')) === 'done' || (await card.innerText()).includes(NOT_SENT), {
					timeout: ANSWERED_MS,
					message: 'the card is answered or says that the question was not sent'
				})
				.toBe(true);
			const waits = (await card.innerText()).includes(NOT_SENT);
			await card.getByTestId('tl-hero-open').or(card).first().click();
			if (waits) await page.getByTestId('tl-msg-refused').click();

			await expect(page.getByTestId('tl-msg-user'), 'the question stands there once').toHaveCount(1, { timeout: 60_000 });
			await expect(page.getByTestId('tl-msg-user')).toContainText(ASKED);
			await expect(page.getByTestId('tl-msg-assistant')).toContainText(ANSWER, { timeout: ANSWERED_MS });
			await expect(page.getByTestId('tl-msg-assistant'), 'and has one answer').toHaveCount(1);
			expect(started.get(id)?.size ?? 0, 'the server started no second answer').toBeLessThanOrEqual(1);
			await chargedOnce(page, id);
			await settled(page);
			await testInfo.attach(`${round}-answered.png`, { body: await page.screenshot(), contentType: 'image/png' });
		});
	}
});

const root = path.resolve(__dirname, '../../../../..');
const compose = path.join(root, 'test-results/ci-private/compose.json');

/** How many lines with these words a server of the isolated run has written. */
function logged(service: 'api' | 'ai-worker', words: string): number {
	const logs: string = execFileSync('docker', ['compose', '-f', compose, 'logs', '--no-color', service], {
		cwd: root,
		encoding: 'utf8',
		timeout: 60_000,
		maxBuffer: 64 * 1024 * 1024
	});
	return logs.split('\n').filter((line) => line.includes(words)).length;
}
const recognisedRepeats = (): number => logged('api', 'resend_of_accepted_turn');
const answersBegun = (): number => logged('ai-worker', 'Received apps.ai.tasks.skill_ask task');

/** The chat of the question, as soon as its words have left the page. */
async function leftThePage(frames: QuestionFrame[]): Promise<string> {
	const chat = (): string =>
		frames.find((f) => f.sent && !!f.chat && ['chat_message_added', 'chat_turn_admit'].includes(f.type))?.chat ?? '';
	await expect.poll(chat, { message: 'the question left the page', timeout: 60_000, intervals: [20] }).not.toBe('');
	return chat();
}

/** Notes the first moment in which the page says that a question was not sent, however short. */
async function noteNotSent(page: Page): Promise<() => Promise<string | null>> {
	const key = 'test_seen_not_sent';
	await page.addInitScript((name: string) => {
		new MutationObserver(() => {
			const text = document.body?.innerText ?? '';
			const at = text.search(/not sent/i);
			if (at >= 0 && !sessionStorage.getItem(name)) sessionStorage.setItem(name, text.slice(Math.max(0, at - 60), at + 40));
		}).observe(document, { subtree: true, childList: true, characterData: true });
	}, key);
	return () => page.evaluate((name: string) => sessionStorage.getItem(name), key);
}

// contract-test: tooling
test('timeline: a question the server has is never called not sent after loading the page again', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	const frames: QuestionFrame[] = watchQuestionFrames(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-reload-after-send');
	const saidNotSent = await noteNotSent(page);
	await openTimeline(page);
	const before = { recognised: recognisedRepeats(), begun: answersBegun() };
	// Its words start after 15 seconds and it is stored at its end, so it is still being written when the app
	// repeats the question. It is never charged.
	await sendUntilCard(page, withMockMarker('Give me a quick tip for Kyoto and Osaka.', 'chat_interrupt_followup'));
	const id = await leftThePage(frames);
	const beforeReload = frames.length;
	await openTimeline(page);

	const card = cardOf(page, id);
	await expect(card, 'the card is there again').toBeVisible({ timeout: 60_000 });
	await expect
		.poll(() => asked(frames, id, beforeReload).length, { message: 'the app sent the unconfirmed question again', timeout: 60_000 })
		.toBeGreaterThan(0);
	const again: QuestionFrame = asked(frames, id, beforeReload)[0];
	// Leaving before the server's own reply to the repeat would let the test pass by luck.
	await expect.poll(() => repliesTo(frames, again).length, { message: 'the server replied to the repeat', timeout: 60_000 }).toBeGreaterThan(0);
	await testInfo.attach('taken-replied.png', { body: await page.screenshot(), contentType: 'image/png' });
	await expect(card, 'it is answered without a tap').toHaveAttribute('data-state', 'done', { timeout: ANSWERED_MS });
	await card.getByTestId('tl-hero-open').or(card).first().click();
	await expect(page.getByTestId('tl-msg-assistant')).toContainText('must survive interruption', { timeout: ANSWERED_MS });
	await expect(page.getByTestId('tl-msg-assistant'), 'one answer').toHaveCount(1);
	await expect(page.getByTestId('tl-msg-user'), 'one question').toHaveCount(1);
	await settled(page);
	await testInfo.attach('taken-answered.png', { body: await page.screenshot(), contentType: 'image/png' });
	await testInfo.attach('question-frames.json', {
		body: JSON.stringify(frames.filter((f) => f.chat === id || (!!again.turn && f.turn === again.turn)), null, 1),
		contentType: 'application/json'
	});

	expect.soft(repliesTo(frames, again).filter((f: QuestionFrame) => f.type === 'error'), 'the repeat was not refused').toEqual([]);
	expect.soft(recognisedRepeats() - before.recognised, 'the server knew the repeat as the question it has').toBeGreaterThan(0);
	expect.soft(answersBegun() - before.begun, 'the server began exactly one answer').toBe(1);
	expect(await saidNotSent(), 'the page never said that the question was not sent').toBeNull();
});

// contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent,chats.completion.recovery-takeover
test('timeline: a question whose page was away until its answer was given up is asked once more with a tap', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	const frames: QuestionFrame[] = watchQuestionFrames(page);
	const line = await connect(page, 'before its confirmation arrives');
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-reload-after-send');
	await openTimeline(page);
	const gaveUp = (): number => logged('ai-worker', 'Client context delivery timed out');
	const before = gaveUp();
	line.arm();
	await sendUntilCard(page);
	const id = await leftThePage(frames);
	await expect.poll(() => line.done, { timeout: 30_000, message: 'the server has the question, the page does not know it' }).toBe(true);
	// The page is away, so the server waits in vain for what the page knows about the question.
	await page.goto('about:blank');
	await expect.poll(gaveUp, { timeout: 90_000, intervals: [2_000], message: 'the server gave the answer up' }).toBeGreaterThan(before);

	await openTimeline(page);
	const card = cardOf(page, id);
	await expect(card, 'the card says that the question was not sent').toContainText(NOT_SENT, { timeout: ANSWERED_MS });
	await testInfo.attach('given-up.png', { body: await page.screenshot(), contentType: 'image/png' });
	await card.getByTestId('tl-hero-open').or(card).first().click();
	await page.getByTestId('tl-msg-refused').click();
	await expect(page.getByTestId('tl-msg-assistant')).toContainText(ANSWER, { timeout: ANSWERED_MS });
	await expect(page.getByTestId('tl-msg-assistant'), 'one answer').toHaveCount(1);
	await expect(page.getByTestId('tl-msg-user'), 'the question stands there once').toHaveCount(1);
	await chargedOnce(page, id);
	await openTimeline(page);
	await expect(card, 'also after loading the page again').toHaveAttribute('data-state', 'done', { timeout: ANSWERED_MS });
	await expect(card).not.toContainText(NOT_SENT);
	await card.getByTestId('tl-hero-open').or(card).first().click();
	await expect(page.getByTestId('tl-msg-user'), 'still once').toHaveCount(1);
	await expect(page.getByTestId('tl-msg-user')).toContainText(ASKED);
	await settled(page);
	await testInfo.attach('given-up-answered.png', { body: await page.screenshot(), contentType: 'image/png' });
});

type Cut = 'before the server has it' | 'before its confirmation arrives';
/**
 * Asks for the prepared reply on every connection. With `cut` it also cuts the connection once, at the frame
 * that carries the question or at the server's word that it has it.
 */
async function connect(page: Page, cut?: Cut): Promise<{ done: boolean; arm: () => void }> {
	const state = { done: false, armed: false, arm: () => void (state.armed = true) };
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		let open = true;
		const hangUp = (): void => {
			state.done = true;
			open = false;
			void server.close();
			void socket.close({ code: 1012, reason: 'connection cut by the test' });
		};
		const meets = (type: string | undefined, wanted: string[]): boolean => state.armed && !state.done && wanted.includes(type ?? '');
		socket.onMessage((frame) => {
			if (!open) return;
			if (cut === 'before the server has it' && meets(read(frame).type, ['chat_turn_admit', 'chat_turn_preflight'])) hangUp();
			else server.send(prepared(frame));
		});
		server.onMessage((frame) => {
			if (!open) return;
			if (cut === 'before its confirmation arrives' && meets(read(frame).type, ['chat_turn_preflight_ack'])) hangUp();
			else socket.send(frame);
		});
	});
	return state;
}

for (const cut of ['before the server has it', 'before its confirmation arrives'] as const) {
	// contract-test: tooling
	test(`timeline: a question whose connection is cut ${cut} is neither lost nor sent twice`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(12 * 60_000);
		skipWithoutCredentials(test, email, password, otpKey);
		await page.setViewportSize({ width: 390, height: 844 });
		const started = answersStarted(page);
		const line = await connect(page, cut);
		await loginToTestAccount(page);
		await installE2EServerContentOverrideGate(page, 'timeline-reload-after-send');
		await openTimeline(page);
		line.arm();
		const id = await sendUntilCard(page);
		await expect.poll(() => line.done, { timeout: 30_000, message: 'the connection was cut' }).toBe(true);

		const card = cardOf(page, id);
		await expect
			.poll(async () => (await card.getAttribute('data-state')) === 'done' || (await card.innerText()).includes(NOT_SENT), {
				timeout: REPEATED_MS,
				message: 'the card is answered or says that the question was not sent'
			})
			.toBe(true);
		const waits = (await card.innerText()).includes(NOT_SENT);
		await testInfo.attach('after-the-cut.png', { body: await page.screenshot(), contentType: 'image/png' });
		await card.getByTestId('tl-hero-open').or(card).first().click();
		if (waits) await page.getByTestId('tl-msg-refused').click();
		await expect(page.getByTestId('tl-msg-assistant')).toContainText(ANSWER, { timeout: REPEATED_MS });
		await expect(page.getByTestId('tl-msg-user'), 'the question stands there once').toHaveCount(1);
		await expect(page.getByTestId('tl-msg-assistant'), 'and has one answer').toHaveCount(1);
		expect(started.get(id)?.size ?? 0, 'the server started no second answer').toBeLessThanOrEqual(1);
		await chargedOnce(page, id);
		await settled(page);
		await testInfo.attach('answered.png', { body: await page.screenshot(), contentType: 'image/png' });
	});
}
