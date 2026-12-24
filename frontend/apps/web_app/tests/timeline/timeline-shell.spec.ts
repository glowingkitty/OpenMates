/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=checks where the header and notices stand, not sound
/**
 * The frame of /dev/timeline with a real signed-in account and the real stack (the answer comes
 * from the committed reply fixture): whole cards with their names, one header at a time, notices
 * below the header, and reused parts of the app follow the timeline's own dark look.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
const HEADER_BOTTOM = 74;

/** Every small card shows its picture and its name, and no card lies over another one. */
async function expectWholeCards(page: Page): Promise<void> {
	const faults = await page.getByTestId('tl-card').evaluateAll((els: Element[]) => {
		const cards = els.filter((el) => !el.hasAttribute('data-hero'));
		const boxes = cards.map((el) => el.getBoundingClientRect());
		const found: string[] = cards.length ? [] : ['no small card to check'];
		cards.forEach((el, i) => {
			const box = boxes[i];
			const picture = el.querySelector('.pic')?.getBoundingClientRect();
			const name = el.querySelector('h3')?.getBoundingClientRect();
			if (!picture || !name) found.push(`card ${i}: no picture or name`);
			else if (picture.height < box.width / 1.7) found.push(`card ${i}: picture only ${picture.height}px high`);
			else if (name.height < 10 || name.top < picture.bottom || name.bottom > box.bottom + 1)
				found.push(`card ${i}: name is not below the picture inside the card`);
			boxes.slice(i + 1).forEach((other, k) => {
				const x = Math.min(box.right, other.right) - Math.max(box.left, other.left);
				const y = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top);
				if (x > 1 && y > 1) found.push(`card ${i} lies over card ${i + 1 + k}`);
			});
		});
		return found;
	});
	expect(faults).toEqual([]);
}

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(`${name}.png`, { path, contentType: 'image/png' });
}

// contract-test: tooling
test('timeline shell: one header, notices below it, dark look', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (error: Error) => pageErrors.push(error.message.slice(0, 300)));

	await page.setViewportSize(PHONE);
	await loginToTestAccount(page);
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByTestId('tl-draw-error')).toHaveCount(0);
	const card = page.getByTestId('tl-card');

	await test.step('a new chat becomes a card; the notice stands below the header', async () => {
		const before = await card.count();
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field')).toBeFocused();
		await page.keyboard.insertText(withMockMarker('What is the capital of Germany?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect.poll(() => card.count(), { timeout: 30_000 }).toBeGreaterThan(before);
		const notice = page.getByTestId('notification-stack');
		await expect(notice).toBeVisible({ timeout: 90_000 });
		const place = await notice.evaluate((el: Element) => {
			const box = el.getBoundingClientRect();
			return { top: parseFloat(getComputedStyle(el).top), centre: box.left + box.width / 2 };
		});
		await shoot(page, testInfo, 'notice-phone');
		expect(place.top).toBeGreaterThanOrEqual(HEADER_BOTTOM);
		expect(Math.abs(place.centre - PHONE.width / 2)).toBeLessThanOrEqual(2);
	});

	await test.step('the finished chat is a whole card', async () => {
		await expect(page.locator('[data-testid="tl-card"][data-state="done"]').first()).toBeAttached({ timeout: 90_000 });
	});

	await test.step('the unbuilt conversation only shows its note after a tap on the handle', async () => {
		const note = page.getByTestId('tl-not-built');
		await expect(note).toHaveCount(0);
		await page.getByTestId('tl-handle').click();
		await expect(note).toHaveAttribute('data-what', 'Conversation');
		await page.getByTestId('tl-handle').click();
		await expect(note).toHaveCount(0);
	});

	await test.step('the line on the left has one strong tick per heading', async () => {
		const headings = await page.getByTestId('tl-scroll').evaluate((el: Element) => el.querySelectorAll('[data-label]').length);
		const ticks = await page.getByTestId('tl-rail').evaluate((el: Element) => ({
			strong: el.querySelectorAll('i.d').length,
			current: el.querySelectorAll('i.on1').length
		}));
		expect(ticks.strong).toBe(headings);
		expect(ticks.current).toBeLessThanOrEqual(1);
	});

	for (const [device, size] of [
		['phone', PHONE],
		['laptop', LAPTOP]
	] as const) {
		await test.step(`an opened card has the only header (${device})`, async () => {
			await page.setViewportSize(size);
			await expect(page.getByTestId('tl-top')).toBeVisible();
			await card.last().scrollIntoViewIfNeeded();
			await expectWholeCards(page);
			await shoot(page, testInfo, `timeline-${device}`);
			await card.last().click();
			await expect(page.getByTestId('tl-card-screen')).toBeVisible();
			await expect(page.getByTestId('tl-top')).toHaveCount(0);
			await expect(page.getByTestId('tl-back')).toHaveCount(1);
			await shoot(page, testInfo, `card-${device}`);
			await page.getByTestId('tl-back').click();
			await expect(page.getByTestId('tl-card-screen')).toBeHidden();
			await expect(page.getByTestId('tl-top')).toBeVisible();
		});
	}

	await test.step('on a laptop the back button names where it returns to', async () => {
		const label = page.getByTestId('tl-back-label');
		await page.setViewportSize(LAPTOP);
		await page.getByTestId('tl-profile').click();
		await expect(label).toHaveText('Timeline');
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'timeline');

		await page.getByTestId('tl-menu').click();
		await page.getByTestId('tl-view-workflows').click();
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'workflows');
		await page.getByTestId('tl-profile').click();
		await expect(label).toHaveText('Workflows');
		await shoot(page, testInfo, 'back-label-laptop');
		await page.setViewportSize(PHONE);
		await expect(page.getByTestId('tl-back')).toBeVisible();
		await expect(label).toHaveCount(0);
		await page.setViewportSize(LAPTOP);
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'workflows');
	});

	await test.step('the dark look reaches reused parts of the app', async () => {
		const fontColour = (): Promise<string> =>
			page
				.getByTestId('tl-ready')
				.evaluate((el: Element) => getComputedStyle(el).getPropertyValue('--color-font-primary').trim());
		const light = await fontColour();
		await page.goto('/dev/timeline?theme=dark');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-theme', 'dark');
		expect(await fontColour()).not.toBe(light);
		await shoot(page, testInfo, 'timeline-laptop-dark');
	});

	expect(pageErrors).toEqual([]);
});
