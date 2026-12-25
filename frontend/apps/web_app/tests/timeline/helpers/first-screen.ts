/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers share CommonJS modules. */
/**
 * The first screen of an account without a chat (approved file:
 * docs/design-concepts/timeline-2026-12/first-steps/index.html). A question that cannot be sent
 * leaves the picture full and the words in the field; one that is sent makes the picture shrink
 * exactly onto the picture of its card. The recording
 * of each test is what is compared with the file.
 */
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../../helpers/cookie-audit');
const { installE2EServerContentOverrideGate, withMockMarker } = require('../../signup-flow-helpers');
const { loginToTestAccount } = require('../../helpers/chat-test-helpers');
const { settled } = require('./settled');
const { expectLook } = require('./first-look');

const ANSWERED = 'What is the capital of Germany?';

interface Moment {
	ms: number;
	/** Edges of the visible part of the moving picture: top, right, bottom, left. */
	picture: number[];
	/** The picture of the first card, in the same way; null while there is no card. */
	card: number[] | null;
	opacity: number;
}
type Marked = Window & { firstMoments?: Moment[] };

/** Notes in every drawn frame where the moving picture and the picture of the card are. */
async function noteMoments(page: Page): Promise<void> {
	await page.evaluate(() => {
		const moments: Moment[] = ((window as Marked).firstMoments = []);
		const look = (): void => {
			const picture = document.querySelector<HTMLElement>('[data-testid="tl-first"] > .picture');
			if (!picture) return;
			const root = document.querySelector('[data-testid="tl-ready"]')?.getBoundingClientRect();
			const card = document.querySelector('[data-hero="true"] [data-testid="tl-card-pic"]')?.getBoundingClientRect();
			const inset = (picture.style.clipPath.match(/-?[\d.]+(?:e-?\d+)?(?=px)/g) ?? []).slice(0, 4).map(Number);
			// `inset()` leaves out what repeats: one value for all, two for both pairs, three with the same sides.
			const [top = 0, right = top, bottom = top, left = right] = clipSides(picture.style.clipPath, inset);
			moments.push({
				ms: performance.now(),
				picture: [top, right, bottom, left],
				card: card && root ? [card.top - root.top, root.right - card.right, root.bottom - card.bottom, card.left - root.left] : null,
				opacity: Number(picture.style.opacity)
			});
			requestAnimationFrame(look);
		};
		/** Only the values before `round` are edges. */
		function clipSides(clip: string, all: number[]): number[] {
			const edges = clip.slice(0, clip.includes('round') ? clip.indexOf('round') : undefined);
			return all.slice(0, (edges.match(/px/g) ?? []).length);
		}
		requestAnimationFrame(look);
	});
}
const moments = (page: Page): Promise<Moment[]> => page.evaluate(() => (window as Marked).firstMoments ?? []);

/** Settings that keep arriving let no check for personal data finish, so a message is refused in the end. */
async function refuseSending(page: Page, on: boolean): Promise<void> {
	await page.evaluate((arriving: boolean) => {
		let last: { step?: string } | undefined;
		Object.defineProperty(window, '__openmatesLastSendDebug', {
			configurable: true,
			get: () => last,
			set: (value: { step?: string }) => {
				last = value;
				if (!arriving || value.step !== 'pii_detection_started') return;
				window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady', { detail: {} }));
			}
		});
	}, on);
}

async function openFirstScreen(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-first'), 'an account without a chat sees the first screen').toBeVisible({ timeout: 30_000 });
}
const shoot = async (page: Page, testInfo: TestInfo, name: string): Promise<void> =>
	testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });

/** As in the approved file: the first card stands high up, the four questions to start with below it. */
async function expectStarters(page: Page, questions: string[]): Promise<void> {
	const cards = page.getByTestId('tl-starter');
	await expect(cards.locator('h3')).toHaveText(questions.map((question) => `Ask: ${question}`));
	await expect(cards.last(), 'all have come in').toHaveCSS('opacity', '1');
	await expect(cards.first(), 'they start on the first screen').toBeInViewport();
	const now = await page.locator('h2[data-day="now"]').boundingBox();
	expect(now?.y ?? Infinity, 'Now stands near the top').toBeLessThan(140);
}
const STARTERS = ['What can I cook tonight?', 'Trains to Hamburg tomorrow?', 'A present for my dad?', 'Do I need an umbrella?'];

/** The picture went onto the card without a jump: it lay exactly on it before it made room for the answer. */
function expectLanded(all: Moment[], screen: string): void {
	const withCard = all.filter((m): m is Moment & { card: number[] } => m.card !== null);
	expect(withCard.length, 'the picture was still there when the card came').toBeGreaterThan(5);
	const off = (m: Moment & { card: number[] }): number => Math.max(...m.picture.map((edge, i) => Math.abs(edge - m.card[i])));
	const landed = withCard.findIndex((m) => off(m) <= 0.5);
	expect(landed, 'the picture ends exactly on the picture of the card').toBeGreaterThanOrEqual(0);
	const after = withCard.slice(landed);
	console.log(`[first-screen] ${screen}: ${all.length} frames, landed after ${Math.round(after[0].ms - withCard[0].ms)} ms`);
	expect(Math.max(...after.map(off)), 'and stays on it').toBeLessThanOrEqual(0.5);
	expect(all.filter((m) => m.card === null).every((m) => m.picture.every((edge) => edge === 0)), 'without a card it stays full').toBe(true);
}

/** Needs an account without a chat, so one screen size for each account. */
export async function firstQuestion(page: Page, testInfo: TestInfo, screen: string, size: { width: number; height: number }): Promise<void> {
	await page.setViewportSize(size);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-first-screen');
	await openFirstScreen(page);
	await noteMoments(page);

	await test.step('it says what to do and shows only the profile button above', async () => {
		await expect(page.getByTestId('tl-first')).toContainText('Ask me anything');
		await expect(page.getByTestId('tl-first-question')).toHaveCount(2);
		for (const question of await page.getByTestId('tl-first-question').all()) {
			await expect(question, 'both questions are on the screen').toBeInViewport({ ratio: 1 });
		}
		await expect(page.getByTestId('tl-profile')).toBeVisible();
		await expect(page.getByTestId('tl-menu')).toBeHidden();
		await expect(page.getByTestId('tl-rail'), 'no line on the left').toHaveCSS('opacity', '0');
		await expectLook(page, { guest: false });
		await expect(page.locator('.safari-browser-tint-sampler.bottom'), 'the picture goes on to the edge').toHaveCSS('background-color', 'rgb(51, 73, 156)');
		await shoot(page, testInfo, `first-${screen}-1-start`);
	});
	await test.step('a question that cannot be sent leaves everything as it was', async () => {
		await refuseSending(page, true);
		const question = page.getByTestId('tl-first-question').first();
		await question.click();
		await expect(page.getByTestId('tl-not-sent')).toHaveText('Not sent yet. Tap to try again.', { timeout: 90_000 });
		await expect(page.getByText('Not sent. Try again'), 'it is said once').toHaveCount(0);
		await expect(page.getByTestId('tl-field'), 'the words are kept').toHaveText('How big is the moon?');
		await expect(page.getByTestId('tl-card'), 'there is no empty first card').toHaveCount(0);
		await expect(page.getByTestId('tl-first')).toContainText('Ask me anything');
		await expect(question, 'the question is back').toHaveCSS('opacity', '1');
		await shoot(page, testInfo, `first-${screen}-2-not-sent`);
		await refuseSending(page, false);
	});
	await test.step('a typed question shrinks the picture onto its card', async () => {
		await page.getByTestId('tl-field').click();
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.insertText(withMockMarker(ANSWERED, 'chat_flow_capital', 'slow'));
		await page.getByTestId('tl-send').click();
		await expect(page.locator('[data-testid="tl-card"][data-hero="true"]')).toBeVisible({ timeout: 90_000 });
		await expect(page.getByTestId('tl-jump-now'), 'no jump button on the picture').toBeHidden({ timeout: 1_000 });
		await shoot(page, testInfo, `first-${screen}-3-on-its-way`);
		await expect(page.getByTestId('tl-menu'), 'the controls come').toBeVisible({ timeout: 10_000 });
		await shoot(page, testInfo, `first-${screen}-4-waiting`);
	});
	await test.step('the answer takes the place of the picture', async () => {
		await expect(page.getByTestId('tl-first')).toHaveCount(0, { timeout: 120_000 });
		await expect(page.getByTestId('tl-card')).toHaveCount(1);
		await shoot(page, testInfo, `first-${screen}-5-answer`);
		expectLanded(await moments(page), screen);
		await expectStarters(page, STARTERS);
	});
	await test.step('it does not come back', async () => {
		await page.goto('/dev/timeline?day=day&theme=light');
		await expect(page.locator('[data-testid="tl-card"][data-hero="true"], [data-testid="tl-card"]').first()).toBeVisible({ timeout: 90_000 });
		await expect(page.getByTestId('tl-first')).toHaveCount(0);
		await expect(page.getByTestId('tl-starter'), 'with one chat the questions are still there').toHaveCount(STARTERS.length);
	});
}

/** Two quick taps ask once. What the answer says is not looked at. Needs an account without a chat. */
export async function tappedQuestion(page: Page, testInfo: TestInfo, screen: string, size: { width: number; height: number }): Promise<void> {
	await page.setViewportSize(size);
	await loginToTestAccount(page);
	await openFirstScreen(page);
	await noteMoments(page);
	await page.getByTestId('tl-first-question').first().dblclick();
	const card = page.locator('[data-testid="tl-card"][data-hero="true"]');
	await expect(card).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-menu'), 'the controls come').toBeVisible({ timeout: 10_000 });
	await expect(page.getByTestId('tl-first'), 'the question is on the picture').toContainText('How big is the moon?');
	await shoot(page, testInfo, `tap-${screen}-1-waiting`);
	await expect(page.getByTestId('tl-first')).toHaveCount(0, { timeout: 120_000 });
	await expect(page.getByTestId('tl-card'), 'two taps make one card').toHaveCount(1);
	await expectStarters(page, STARTERS);
	await shoot(page, testInfo, `tap-${screen}-2-end`);
	expectLanded(await moments(page), screen);
	// One of the questions below asks as well, once, in a chat of its own (conversation/api.svelte.ts).
	// With a second chat the account is no longer new.
	const firstId = await page.getByTestId('tl-card').getAttribute('data-card-id');
	await page.getByTestId('tl-starter').first().dblclick();
	await expect(page.getByTestId('tl-card'), 'two taps make one more card').toHaveCount(2, { timeout: 90_000 });
	await expect(page.getByTestId('tl-starter'), 'the questions to start with are gone').toHaveCount(0);
	await expect(page.getByTestId('tl-not-sent'), 'it was sent, so nothing says otherwise').toHaveCount(0);
	await shoot(page, testInfo, `tap-${screen}-3-second`);
	await page.locator(`[data-testid="tl-card"]:not([data-card-id="${firstId}"])`).click();
	const asked = page.getByTestId('tl-msg-user').filter({ hasText: STARTERS[0] });
	await expect(asked, 'two taps ask once').toHaveCount(1, { timeout: 60_000 });
	await expect(page.getByTestId('tl-msg-user'), 'the first question is not in this chat').toHaveCount(1);
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-card')).toHaveCount(2, { timeout: 90_000 });
	await expect(page.getByTestId('tl-starter')).toHaveCount(0);
	await expect(page.getByTestId('tl-idea').first(), 'the ideas to ask take their place').toBeVisible({ timeout: 60_000 });
	await expect(page.locator('h2[data-day=foryou]'), 'under one heading').toHaveCount(1);
	for (const pic of await page.getByTestId('tl-card-pic').all()) {
		await expect(pic, 'no card stays empty').toHaveAttribute('data-picture', /./, { timeout: 30_000 });
	}
	await settled(page);
	await shoot(page, testInfo, `tap-${screen}-4-two-chats`);
}
