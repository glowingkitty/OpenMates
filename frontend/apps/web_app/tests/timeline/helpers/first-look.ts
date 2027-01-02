/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers share CommonJS modules. */
/**
 * How the first screen stands, as the owner corrected the approved file on 25 Dec: everything is
 * centred on every size, the software's name is top left, the balloon is not behind a question
 * card, and people without an account see the terms below the buttons. Nothing is underlined.
 */
import type { Locator, Page } from '@playwright/test';

const { expect } = require('../../helpers/cookie-audit');

type Box = { x: number; y: number; width: number; height: number };
async function boxOf(what: Locator): Promise<Box> {
	const box = await what.boundingBox();
	if (!box) throw new Error('it is not drawn');
	return box;
}

/** `dark`: the page was opened in the dark look. */
export async function expectLook(page: Page, { guest, dark = false }: { guest: boolean; dark?: boolean }): Promise<void> {
	const first = page.getByTestId('tl-first');
	const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
	const middle = (box: Box): number => box.x + box.width / 2;

	for (const words of [first.locator('h1'), first.locator('.words p')]) {
		await expect(words).toHaveCSS('text-align', 'center');
		expect(Math.abs(middle(await boxOf(words)) - width / 2), 'the words stand in the middle').toBeLessThanOrEqual(1);
	}
	// People without an account cannot make calls, so the line does not send them to the big button.
	await expect(page.getByTestId('tl-first-line')).toHaveText(guest ? 'Type your question, or tap one below.' : 'Tap the button and talk, or type.');
	const cards = await Promise.all((await page.getByTestId('tl-first-question').all()).map(boxOf));
	const left = Math.min(...cards.map((card) => card.x));
	const right = Math.max(...cards.map((card) => card.x + card.width));
	const top = Math.min(...cards.map((card) => card.y));
	expect(Math.abs((left + right) / 2 - width / 2), 'the two cards stand in the middle').toBeLessThanOrEqual(1);

	const name = page.getByTestId('tl-first-name');
	await expect(name).toHaveText('OpenMates');
	await expect(name.locator('b')).toHaveCSS('color', 'rgb(72, 103, 205)');
	await expect(name.locator('span')).toHaveCSS('color', dark ? 'rgb(255, 255, 255)' : 'rgb(29, 33, 69)');
	const logo = name.locator('img');
	expect(await logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), 'the logo is there').toBe(true);
	await expect(logo).not.toHaveCSS('border-radius', '0px');
	const [mark, profile] = [await boxOf(name), await boxOf(page.getByTestId('tl-profile'))];
	expect(mark.x, 'top left').toBeLessThan(30);
	expect(Math.abs(mark.y + mark.height / 2 - profile.y - profile.height / 2), 'in one line with the profile button').toBeLessThanOrEqual(1);

	const balloon = await boxOf(first.locator('g.balloon'));
	const beside = balloon.x + balloon.width < left || balloon.y + balloon.height < top;
	expect(beside, 'the balloon is not behind a card').toBe(true);
	const line = await boxOf(first.locator('.words p'));
	expect(balloon.y, 'nor behind the words').toBeGreaterThanOrEqual(line.y + line.height);
	const flock = await boxOf(first.locator('g.birds'));
	if (width < 700) expect(flock.y, 'nor are the birds').toBeGreaterThanOrEqual(line.y + line.height);
	if (width > height && width >= 1000) expect(balloon.x + balloon.width, 'it stands beside the cards').toBeLessThan(left);

	const terms = page.getByTestId('tl-first-terms');
	await expect(terms, 'only people without an account see the terms').toHaveCount(guest ? 1 : 0);
	if (guest) {
		await expect(terms).toHaveText('By asking, you accept the terms and the privacy policy.');
		const small = await boxOf(terms);
		const bar = await boxOf(page.getByTestId('tl-mic'));
		expect(small.y, 'below the buttons').toBeGreaterThanOrEqual(bar.y + bar.height);
		expect(small.y + small.height, 'on the screen').toBeLessThanOrEqual(height);
		expect(Math.round(small.height / 19), 'two lines on the phone, one on a wide screen').toBe(width < 700 ? 2 : 1);
		for (const [slug, words] of [['terms', 'terms'], ['privacy', 'privacy policy']]) {
			const link = page.getByTestId(`tl-first-open-${slug}`);
			await expect(link).toHaveText(words);
			await expect(link).toHaveAttribute('href', new RegExp(`/legal/${slug}\\?lang=en`));
			await expect(link).toHaveCSS('font-weight', '700');
			await link.click({ trial: true, timeout: 10_000 });
		}
		for (const button of ['tl-type', 'tl-mic', 'tl-plus']) await page.getByTestId(button).click({ trial: true, timeout: 10_000 });
	}
	const underlined = await page.locator('.tl-root *').evaluateAll((all: Element[]) => all.filter((el) => getComputedStyle(el).textDecorationLine.includes('underline')).length);
	expect(underlined, 'nothing is underlined').toBe(0);
}
