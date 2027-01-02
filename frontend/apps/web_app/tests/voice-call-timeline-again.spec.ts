/**
 * Calls in a row on the new timeline. The second one starts empty: nothing that was said in the
 * first call may stand in its call bar, not even for a moment. Until the sorting is live every call
 * has a card of its own, which comes with the first question; a call without a word leaves none.
 *
 * The file name matters: CI gives the speech worker and the recorded voice only to
 * voice-call*.spec.ts.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import { installNativeVoiceInput, nativeVoiceInput } from './helpers/voice-call-test-helpers';
import { DEVICES, askCapital, openTimeline, picture, acknowledgeVoice } from './timeline/helpers/call-conversation';
import type { Page, TestInfo } from '@playwright/test';

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) }, actionTimeout: 15_000, hasTouch: true });
test.describe.configure({ retries: 0 });

type Watched = Window & { __said: string[]; __moods: string[] };

/** Keeps every text that the call bar shows as said, also one that is gone a frame later. */
const watchWords = (page: Page): Promise<void> =>
	page.evaluate(() => {
		const seen: string[] = ((window as unknown as Watched).__said = []);
		const look = (): void => {
			for (const said of document.querySelectorAll('[data-testid="tl-call-said"]')) {
				const words = said.textContent?.trim();
				if (words && seen.at(-1) !== words) seen.push(words);
			}
		};
		new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
		look();
	});
/** Every state of the glow, to tell in the report whether the first answer was spoken aloud. */
const watchMoods = (page: Page): Promise<void> =>
	page.evaluate(() => {
		const moods: string[] = ((window as unknown as Watched).__moods = []);
		new MutationObserver(() => {
			const mood = document.querySelector<HTMLElement>('[data-testid="tl-call-glow"]')?.dataset.mood;
			if (mood && moods.at(-1) !== mood) moods.push(mood);
		}).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-mood'] });
	});
const wordsSeen = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as Watched).__said);

/** The chats that have a card now, without doubles (a card glides from one place to another). */
const cardsShown = (page: Page): Promise<string[]> =>
	page.getByTestId('tl-card').evaluateAll((cards) => [...new Set(cards.map((card) => (card as HTMLElement).dataset.cardId ?? ''))].sort());

// contract-test: direct surface=gui.web assertions=conversation-routing.call.interim-card
test('a second call starts without the words of the first', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	await page.setViewportSize(DEVICES[0].size);
	await installNativeVoiceInput(page);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await acknowledgeVoice(page);
	await openTimeline(page, 'light');

	const bar = page.getByTestId('tl-call-bar');
	const line = page.getByTestId('tl-call-line');
	const answer = page.locator('[data-testid="tl-call-said"][data-ai="true"]');
	const speak = async (): Promise<void> => {
		await expect.poll(async () => (await nativeVoiceInput(page)).speechReady).toBe(true);
		await page.evaluate(() =>
			(window as unknown as { __nativeVoiceInput: { play: (short: boolean) => void } }).__nativeVoiceInput.play(false)
		);
	};
	const call = async (): Promise<void> => {
		await page.getByTestId('tl-mic').tap();
		await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
		await expect(line).toContainText('Listening', { timeout: 20_000 });
	};

	await watchMoods(page);
	// The account's own cards, or the picture of an empty account, appear a moment after the page itself.
	const older = page.getByTestId('tl-card').first();
	const empty = page.getByTestId('tl-first');
	await expect(older.or(empty).first()).toBeVisible({ timeout: 45_000 });
	if (await empty.isVisible()) await askCapital(page);
	await expect(older).toBeVisible({ timeout: 90_000 });
	const before = await cardsShown(page);
	await call();
	// playwright-determinism: allow (nobody speaks, so no card may appear and there is nothing to wait for)
	await page.waitForTimeout(4_000);
	expect(await cardsShown(page), 'no card while nothing was said').toEqual(before);
	await picture(page, testInfo, 'first-call-listening');
	await speak();
	await expect(answer).toContainText('noodles', { timeout: 120_000 });
	const moods = await page.evaluate(() => (window as unknown as Watched).__moods);
	testInfo.annotations.push({ type: 'glow in the first call', description: moods.join(', ') });
	await picture(page, testInfo, 'first-call-answer');
	await page.getByTestId('tl-call-end').tap();
	await expect(bar).toHaveCount(0);
	await expect.poll(async () => (await cardsShown(page)).length, { message: 'the first call has one card' }).toBe(before.length + 1);
	const afterFirst = await cardsShown(page);
	expect(afterFirst).toEqual(expect.arrayContaining(before));

	await watchWords(page);
	await call();
	// playwright-determinism: allow (nobody speaks, so nothing may appear and there is nothing to wait for)
	await page.waitForTimeout(6_000);
	await picture(page, testInfo, 'second-call-start');
	expect(await wordsSeen(page), 'nothing of the first call').toEqual([]);
	expect(await cardsShown(page), 'no card while nothing was said').toEqual(afterFirst);
	await expect(line).toContainText('Listening');

	await speak();
	await expect(page.getByTestId('tl-call-said').filter({ hasText: 'ramen' }).first(), 'the words just spoken').toHaveAttribute('data-ai', 'false', { timeout: 90_000 });
	await expect(answer, 'the new answer is shown').toBeVisible({ timeout: 120_000 });
	await picture(page, testInfo, 'second-call-answer');
	await page.getByTestId('tl-call-end').tap();
	await expect(bar).toHaveCount(0);
	await expect.poll(async () => (await cardsShown(page)).length, { message: 'the second call has a card of its own' }).toBe(afterFirst.length + 1);
	const afterSecond = await cardsShown(page);
	expect(afterSecond, 'the first call keeps its card').toEqual(expect.arrayContaining(afterFirst));
	await page.getByTestId('tl-conversation-handle').click();
	await expect(page.getByTestId('tl-conversation-answer'), 'the conversation shows the last call alone').toHaveCount(1);
	await picture(page, testInfo, 'second-call-conversation');
	await page.getByTestId('tl-conversation-grab').click();

	await call();
	await page.getByTestId('tl-call-end').tap();
	await expect(bar).toHaveCount(0);
	// playwright-determinism: allow (a card must not appear later either, so there is nothing to wait for)
	await page.waitForTimeout(4_000);
	expect(await cardsShown(page), 'a call without a word leaves no card').toEqual(afterSecond);
	await picture(page, testInfo, 'after-a-silent-call');
});
