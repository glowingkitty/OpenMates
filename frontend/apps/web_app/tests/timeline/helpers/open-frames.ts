/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Films every drawn picture while a card opens and closes and counts the points that have the
 * colour of the card's own picture (the sides of the sunflower, a colour nothing else here has).
 * On the way in their number only grows, on the way out it only falls: a picture that turns white
 * loses them, and a finished screen that shows before the glide has more of them than what follows.
 */
import type { Browser, Page, TestInfo } from '@playwright/test';
import type { Device } from './webkit-devices';

const { test, expect } = require('../../helpers/cookie-audit');
const { getTestAccount } = require('../../signup-flow-helpers');
const { skipWithoutCredentials } = require('../../helpers/env-guard');
const { loginToTestAccount } = require('../../helpers/chat-test-helpers');
const { seedPictureChats } = require('./seed-picture-chats');
const { settled } = require('./settled');
const { signedInDevice } = require('./webkit-devices');

const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const { email, password, otpKey } = getTestAccount();
const SIDES = [169, 160, 140];
const NEAR = 16;
/** Two pictures on top of each other and the film's own compression cost a few points on the way. */
const KEPT = 0.7;

interface Drawn {
	ms: number;
	points: number;
}

/** Counts in `reader`, a page that is not being filmed, and lays the pictures out on one sheet. */
async function read(reader: Page, film: { ms: number; jpeg: Buffer }[]): Promise<{ drawn: Drawn[]; sheet: Buffer }> {
	const found = await reader.evaluate(
		async ({ pictures, sides, near }) => {
			const drawn: { ms: number; points: number }[] = [];
			const sheet = document.createElement('canvas');
			const columns = 12;
			const wide = 160;
			for (const [i, picture] of pictures.entries()) {
				const bytes = Uint8Array.from(atob(picture.jpeg), (c) => c.charCodeAt(0));
				const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
				const whole = document.createElement('canvas');
				whole.width = image.width;
				whole.height = image.height;
				const pen = whole.getContext('2d', { willReadFrequently: true });
				if (!pen) throw new Error('This browser draws no canvas.');
				pen.drawImage(image, 0, 0);
				const { data } = pen.getImageData(0, 0, image.width, image.height);
				let points = 0;
				for (let at = 0; at < data.length; at += 4) if (sides.every((value, c) => Math.abs(data[at + c] - value) <= near)) points += 1;
				drawn.push({ ms: picture.ms, points });
				const high = Math.round((wide * image.height) / image.width);
				if (i === 0) {
					sheet.width = columns * wide;
					sheet.height = Math.ceil(pictures.length / columns) * (high + 14);
				}
				const onSheet = sheet.getContext('2d');
				const [x, y] = [(i % columns) * wide, Math.floor(i / columns) * (high + 14)];
				onSheet?.drawImage(whole, x, y + 14, wide - 4, high);
				if (onSheet) onSheet.fillStyle = '#c00';
				onSheet?.fillText(`${picture.ms} ms, ${points}`, x + 2, y + 10);
			}
			return { drawn, sheet: sheet.toDataURL('image/jpeg', 0.85).split(',')[1] };
		},
		{ pictures: film.map((f) => ({ ms: f.ms, jpeg: f.jpeg.toString('base64') })), sides: SIDES, near: NEAR }
	);
	return { drawn: found.drawn, sheet: Buffer.from(found.sheet, 'base64') };
}

/** Every picture that is drawn from just before `act` until the page rests. */
async function film(page: Page, act: () => Promise<void>): Promise<{ ms: number; jpeg: Buffer }[]> {
	const taken: { at: number; jpeg: Buffer }[] = [];
	await page.screencast.start({ onFrame: ({ data }) => void taken.push({ at: Date.now(), jpeg: data }), size: page.viewportSize() ?? undefined, quality: 85 });
	await page.waitForTimeout(400);
	const start = Date.now();
	await act();
	await page.waitForTimeout(1_500);
	await page.screencast.stop();
	const still = taken.findLast((f) => f.at <= start) ?? taken[0];
	const all = [still, ...taken.filter((f) => f.at > start)];
	return all.filter((f, i) => i === 0 || !f.jpeg.equals(all[i - 1].jpeg)).map((f) => ({ ms: Math.max(0, f.at - start), jpeg: f.jpeg }));
}

/** What is wrong with a movement in which the number of points should only grow. */
function falls(drawn: Drawn[]): string[] {
	let most = 0;
	return drawn.flatMap(({ ms, points }) => {
		most = Math.max(most, points);
		return points < most * KEPT ? [`${ms} ms: ${points} of ${most}`] : [];
	});
}

export async function opensWithoutFlash(page: Page, testInfo: TestInfo, device: Device, launch: () => Promise<Browser>): Promise<void> {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const chats: { kind: string; chatId: string }[] = await seedPictureChats(page, { kinds: ['none', 'image', 'flower', 'image', 'none'] });
	const flower = chats.find((chat) => chat.kind === 'flower');
	const reader = await page.context().newPage();
	const browser = await launch();
	try {
		const { context, page: own } = await signedInDevice(browser, device);
		await own.goto(`${BASE}/dev/timeline?day=day&theme=light`);
		await expect(own.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		const card = own.locator(`[data-testid="tl-card"][data-card-id="${flower?.chatId}"]`);
		await expect(card).toBeVisible({ timeout: 30_000 });
		await card.scrollIntoViewIfNeeded();
		const press = async (target: typeof card): Promise<void> => (device.touch ? target.tap() : target.click());
		for (const round of ['first', 'again']) {
			await settled(own, 1_000, 10_000);
			const opening = await read(reader, await film(own, () => press(card)));
			await testInfo.attach(`${device.name}-${round}-opening.jpg`, { body: opening.sheet, contentType: 'image/jpeg' });
			await expect(own.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', flower?.chatId ?? '');
			await settled(own, 1_000, 10_000);
			const closing = await read(reader, await film(own, () => press(own.getByTestId('tl-back'))));
			await testInfo.attach(`${device.name}-${round}-closing.jpg`, { body: closing.sheet, contentType: 'image/jpeg' });
			await expect(own.getByTestId('tl-card-screen')).toHaveCount(0);
			console.log(`[open-frames] ${device.name} ${round} opening ${JSON.stringify(opening.drawn.map((d) => [d.ms, d.points]))}`);
			console.log(`[open-frames] ${device.name} ${round} closing ${JSON.stringify(closing.drawn.map((d) => [d.ms, d.points]))}`);
			for (const { drawn } of [opening, closing]) {
				expect(drawn.length, 'the movement was filmed').toBeGreaterThan(6);
				expect(Math.min(drawn[0].points, drawn[drawn.length - 1].points), 'the picture is on both screens').toBeGreaterThan(300);
			}
			expect(opening.drawn[opening.drawn.length - 1].points, 'it is larger on the opened card').toBeGreaterThan(opening.drawn[0].points * 1.2);
			expect.soft(falls(opening.drawn), `${round} opening: the picture keeps its colours and only grows`).toEqual([]);
			expect.soft(falls(closing.drawn.toReversed()), `${round} closing: the picture keeps its colours and only shrinks`).toEqual([]);
		}
		await context.close();
	} finally {
		await browser.close();
	}
}
