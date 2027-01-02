/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * A brand new chat started from the timeline: the typed question is sent, and its card shows it as
 * the person's message in a bubble, from the card's first frame on. The answer arrives, and the card carries the chat's title. An
 * answer of plain words is no picture, so the bubble stays, on the next visit too, where it is on
 * the card from the first look on. One place for the whole way of a new chat: checks of sending,
 * of the opened chat and of the card's place belong here too.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');

const { email, password, otpKey } = getTestAccount();
const SCREENS = [
	['phone', { width: 390, height: 844 }],
	['ipad', { width: 820, height: 1180 }],
	['laptop', { width: 1280, height: 800 }]
] as const;
const QUESTION = 'What is the capital of Germany?';

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
}

interface FirstLook {
	/** Cards on the screen in the first frame that has any, and which picture each has. */
	cards: { id: string; picture: string | null; height: number }[];
	/** From the start of the page to that frame, and to the frame in which every card has its picture. */
	cardsMs: number;
	picturesMs: number;
}

/** From the next page on: notes what the cards show in the first frame they are painted in. */
const noteFirstLook = async (page: Page): Promise<void> => {
	await page.addInitScript(() => {
		const look = (): void => {
			const cards = [...document.querySelectorAll('[data-testid="tl-card"]')].flatMap((card) => {
				const box = card.getBoundingClientRect();
				const pic = card.querySelector('[data-testid="tl-card-pic"]');
				if (!pic || box.width === 0 || box.bottom <= 0 || box.top >= innerHeight) return [];
				return [{ id: card.getAttribute('data-card-id') ?? '', picture: pic.getAttribute('data-picture'), height: Math.round(box.height) }];
			});
			const page = window as unknown as { firstLook?: FirstLook };
			if (cards.length > 0) page.firstLook ??= { cards, cardsMs: performance.now(), picturesMs: 0 };
			if (page.firstLook && cards.every((card) => card.picture)) {
				page.firstLook.picturesMs = performance.now();
				return;
			}
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});
};
const firstLook = async (page: Page): Promise<FirstLook> => {
	await page.waitForFunction(() => (window as unknown as { firstLook?: FirstLook }).firstLook?.picturesMs, undefined, { timeout: 45_000 });
	return page.evaluate(() => (window as unknown as { firstLook: FirstLook }).firstLook);
};

/** The chats of cards that are not older than `since`: an older one that loads late is not the new one. The card under Now carries no time. */
const cardIds = (page: Page, since = 0): Promise<(string | null)[]> =>
	page
		.getByTestId('tl-card')
		.evaluateAll((cards: Element[], from: number) => cards.filter((card) => Number(card.getAttribute('data-time') ?? from) >= from).map((card) => card.getAttribute('data-card-id')), since);

/** From now on: how long the card of a chat that is not in `before` stands there with an empty picture. */
const noteEmpty = (page: Page, before: (string | null)[]): Promise<void> =>
	page.evaluate((known: (string | null)[]) => {
		const note = { frames: 0, emptyFrames: 0, words: '' };
		(window as unknown as { newCard: typeof note }).newCard = note;
		const look = (): void => {
			const card = [...document.querySelectorAll('[data-testid="tl-card"]')].find((c) => !known.includes(c.getAttribute('data-card-id')) && !c.hasAttribute('data-time'));
			const pic = card?.querySelector('[data-testid="tl-card-pic"]');
			if (pic) {
				note.frames += 1;
				if (!pic.getAttribute('data-picture')) note.emptyFrames += 1;
				else {
					note.words = pic.textContent?.trim() ?? '';
					return;
				}
			}
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	}, before);

interface TurnFrame {
	type: string;
	keepsDraft: boolean;
	purpose?: string;
	at: number;
}

/** The frames that carry a question to the server, in their order; no content is kept. */
function noteTurnFrames(page: Page): TurnFrame[] {
	const sent: TurnFrame[] = [];
	page.on('websocket', (socket) =>
		socket.on('framesent', ({ payload }) => {
			const text = String(payload);
			if (!/^\{\s*"type"\s*:\s*"(chat_turn_admit|chat_turn_preflight|chat_message_added|personal_send_context_snapshot)"/.test(text)) return;
			const frame = JSON.parse(text) as { type: string; payload?: { purpose?: string; inference_request?: { preserve_draft?: boolean } } };
			sent.push({ type: frame.type, keepsDraft: frame.payload?.inference_request?.preserve_draft === true, purpose: frame.payload?.purpose, at: Date.now() });
		})
	);
	return sent;
}

/** Types a question on the timeline and sends it; returns the id of the new card. */
async function startChat(page: Page, words: string, pressed: () => void = () => {}): Promise<string> {
	await settled(page);
	const before = await cardIds(page);
	await page.getByTestId('tl-type').click();
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.insertText(words);
	// The time on a card has whole seconds.
	const sentAt = (await page.evaluate(() => Date.now())) - 1_000;
	await noteEmpty(page, before);
	pressed();
	await page.getByTestId('tl-send').click();
	let started = '';
	await expect
		.poll(async () => (started = (await cardIds(page, sentAt)).find((id) => id && !before.includes(id)) ?? ''), {
			timeout: 30_000,
			message: 'the new chat is a card on the timeline'
		})
		.not.toBe('');
	return started;
}

for (const [screen, size] of SCREENS) {
	// contract-test: tooling
	test(`timeline: a new chat gets its answer, and its card has a title and a picture (${screen})`, async (
		{ page }: { page: Page },
		testInfo: TestInfo
	) => {
		test.setTimeout(6 * 60_000);
		skipWithoutCredentials(test, email, password, otpKey);
		await page.setViewportSize(size);
		await loginToTestAccount(page);
		// Without it the question goes out with no recorded answer.
		await installE2EServerContentOverrideGate(page, 'timeline-new-chat');
		const frames = noteTurnFrames(page);
		await openTimeline(page);

		let pressedAt = Infinity;
		const id = await startChat(page, withMockMarker(QUESTION, 'chat_flow_capital', 'slow'), () => (pressedAt = Date.now()));
		await expect
			.poll(() => frames.filter((f) => f.type !== 'personal_send_context_snapshot').map(({ type, keepsDraft }) => ({ type, keepsDraft })), {
				timeout: 30_000,
				message: 'the question leaves in one frame, and the draft of the field stays'
			})
			.toEqual([{ type: 'chat_turn_admit', keepsDraft: true }]);
		const asked = frames.filter((f) => f.type === 'personal_send_context_snapshot' && f.purpose === 'send');
		expect(asked.length, 'the privacy settings on the server are asked for').toBeGreaterThan(0);
		expect(asked.filter((f) => f.at < pressedAt), 'at the press, never while the person types').toEqual([]);
		const card = page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();
		const picture = card.getByTestId('tl-card-pic').first();
		await expect(card, 'the chat just started stands under Now').toHaveAttribute('data-hero', 'true');
		const expectBubble = async (when: string): Promise<void> => {
			await expect(picture, when).toHaveAttribute('data-picture', 'message', { timeout: 45_000 });
			await expect(picture.getByTestId('tl-card-bubble'), `one bubble: ${when}`).toHaveCount(1);
			await expect(picture, `the person's own message: ${when}`).toContainText(QUESTION);
			await expect(picture, `the answer is not shown as a message: ${when}`).not.toContainText('Berlin');
		};
		/** The answer is one short sentence, and no picture is asked for here: that sentence in full, as a message of OpenMates. */
		const expectAnswer = async (when: string): Promise<void> => {
			await expect(picture, when).toHaveAttribute('data-picture', 'drawn', { timeout: 45_000 });
			await expect(picture.getByTestId('tl-card-bubble'), `one bubble: ${when}`).toHaveCount(1);
			await expect(picture.getByTestId('tl-card-bubble'), `it took the place of the question: ${when}`).toHaveAttribute('data-from', 'openmates');
			await expect(picture, `the title stands below the picture only: ${when}`).not.toContainText('Capital of Germany');
			await expect(picture, `the answer: ${when}`).toContainText('Berlin');
			await expect(picture, `nothing is cut: ${when}`).not.toContainText('…');
		};
		const expectWhole = async (when: string): Promise<void> => {
			await expect(card, when).toHaveAttribute('data-state', 'done', { timeout: 90_000 });
			if (when === 'after the answer') {
				await expect(card, 'the newest chat stands under Now').toHaveAttribute('data-hero', 'true');
				await expect(card, 'and is on the screen without scrolling').toBeInViewport();
			}
			await expect(page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`), `one card only: ${when}`).toHaveCount(1);
			await expect(card, when).toContainText('Capital of Germany');
			await expect(card, when).not.toContainText(/Untitled chat|New chat/);
			await expectAnswer(when);
			await card.scrollIntoViewIfNeeded();
			await settled(page);
			await testInfo.attach(`new-chat-${screen}-${when}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		};

		const waitingBox = await test.step('the message stands on the card while the answer is awaited', async () => {
			await expectBubble('waiting');
			const first = await page.evaluate(() => (window as unknown as { newCard: { frames: number; emptyFrames: number; words: string } }).newCard);
			console.log(`[new-chat] ${screen}: the new card stood empty for ${first.emptyFrames} of ${first.frames} frames`);
			expect(first.emptyFrames, 'the new card has the message from its first frame on').toBe(0);
			expect(first.words, 'and it is the whole message').toContain(QUESTION);
			await testInfo.attach(`new-chat-${screen}-waiting.png`, { body: await page.screenshot(), contentType: 'image/png' });
			return picture.boundingBox();
		});
		await test.step('the answer arrives and the card is whole', async () => {
			await expectWhole('after the answer');
			const now = await picture.boundingBox();
			expect([now?.width, now?.height], 'the picture area keeps its size').toEqual([waitingBox?.width, waitingBox?.height]);
		});
		await test.step('it is still there on the next visit', async () => {
			await noteFirstLook(page);
			await openTimeline(page);
			const { cards, cardsMs, picturesMs } = await firstLook(page);
			console.log(`[new-chat] ${screen}: ${cards.length} cards after ${Math.round(cardsMs)} ms, all pictures after ${Math.round(picturesMs)} ms`);
			expect(cards.length, 'cards on the screen at the first look').toBeGreaterThan(0);
			expect(cards.filter((c) => !c.picture), 'a kept picture is on its card from the first look on').toEqual([]);
			await expectWhole('next visit');
			for (const { id: seen, height } of cards) {
				const box = await page.locator(`[data-testid="tl-card"][data-card-id="${seen}"]`).first().boundingBox();
				expect(Math.abs((box?.height ?? 0) - height), `the card keeps its height: ${seen}`).toBeLessThanOrEqual(1);
			}
		});
		await test.step('one tap opens it, and a question typed there is sent and answered too', async () => {
			await card.scrollIntoViewIfNeeded();
			await settled(page);
			await card.click();
			await expect(page.getByTestId('tl-chat')).toBeVisible({ timeout: 30_000 });
			const questions = page.getByTestId('tl-msg-user');
			const answers = page.getByTestId('tl-msg-assistant');
			await expect(questions, 'the first question').toContainText([QUESTION]);
			await expect(answers, 'and its answer').toContainText(['Berlin']);
			await page.getByTestId('tl-type').click();
			await expect(page.getByTestId('tl-field')).toBeFocused();
			await page.keyboard.insertText(withMockMarker('And of Japan?', 'follow_up_suggestions'));
			await page.getByTestId('tl-send').click();
			await expect(questions, 'it stands below the first one').toContainText([QUESTION, 'And of Japan?'], { timeout: 30_000 });
			await expect(answers, 'each question has its answer').toHaveCount(2, { timeout: 90_000 });
			await expect(answers.last()).toHaveAttribute('data-streaming', 'false', { timeout: 90_000 });
			await expect(answers.last(), 'with words in it').toHaveText(/\p{L}{3}/u);
			await expect(page.getByTestId('tl-not-sent')).toHaveCount(0);
			await settled(page);
			await testInfo.attach(`new-chat-${screen}-second-answer.png`, { body: await page.screenshot(), contentType: 'image/png' });
			await page.getByTestId('tl-back').click();
			await expect(page.getByTestId('tl-card-screen')).toBeHidden();
			await expect(page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`), 'still one card').toHaveCount(1);
		});
		await test.step('while another question is answered, the card shows that question', async () => {
			await card.scrollIntoViewIfNeeded();
			await settled(page);
			const before = await picture.boundingBox();
			await card.click();
			await expect(page.getByTestId('tl-chat')).toBeVisible({ timeout: 30_000 });
			await page.getByTestId('tl-type').click();
			await expect(page.getByTestId('tl-field')).toBeFocused();
			await page.keyboard.insertText(withMockMarker('And once more, of Germany?', 'chat_flow_capital', 'slow'));
			await page.getByTestId('tl-send').click();
			await expect(page.getByTestId('tl-msg-user')).toHaveCount(3, { timeout: 30_000 });
			await page.getByTestId('tl-back').click();
			const bubble = picture.getByTestId('tl-card-bubble');
			await expect(bubble.and(page.locator('[data-from="me"]'))).toContainText('And once more, of Germany?', { timeout: 15_000 });
			await settled(page);
			await testInfo.attach(`new-chat-${screen}-follow-up.png`, { body: await page.screenshot(), contentType: 'image/png' });
			const now = await picture.boundingBox();
			expect([now?.width, now?.height], 'the picture area keeps its size').toEqual([before?.width, before?.height]);
			await expect(card).toHaveAttribute('data-state', 'done', { timeout: 90_000 });
			await expect(picture, 'the answer takes its place').not.toContainText('And once more, of Germany?', { timeout: 45_000 });
			await expect(picture).toHaveAttribute('data-picture', 'drawn');
		});
	});
}
