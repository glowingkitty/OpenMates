/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A question about exactly one opened result, on a phone and on a laptop: the page stays in view
 * (small above the chat, or beside it), what was marked on it goes into the field as a picture, the
 * message names the result once, and neither the next question nor one after closing does. The
 * result is stored by a client; the answers are recorded ones.
 */
import type { Page, TestInfo, WebSocket } from '@playwright/test';
import { picture } from './helpers/call-conversation';
import { settled } from './helpers/settled';
import { storeFinishedChats, type FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');

const SPEC = 'timeline/timeline-result-question.spec.ts';
const DEVICES = [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
] as const;
const { email, password, otpKey } = getTestAccount();

function dinner(embedId: string): FinishedChat {
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title: 'Restaurants nearby', question: 'Where can we eat tonight?', icon: 'utensils', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'website', embed_id: embedId })}\n${fence}\n\nThis guide has a good list.`,
		embeds: [{
			id: embedId, type: 'website', appId: 'web', skillId: 'search',
			content: {
				url: 'https://example.org/restaurants', title: 'Ten places for dinner by the river',
				description: 'From small wine bars to long tables under the trees: ten places that are open late.',
				extra_snippets: ['Most kitchens close at ten, two of them stay open until midnight.']
			}
		}]
	};
}

test.beforeAll(() => ensureIsolatedRecoveryEpoch(SPEC));

for (const device of DEVICES) {
	// contract-test: tooling
	test(`a question about an opened result names it once (${device.name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(10 * 60_000);
		skipWithoutCredentials(test, email, password, otpKey);
		await page.setViewportSize(device.size);
		const embedId: string = randomUUID();
		/** For each question that left the device: whether it named the result. */
		const left: Record<string, boolean> = {};
		page.on('websocket', (socket: WebSocket) =>
			socket.on('framesent', ({ payload }: { payload: string | Buffer }) => {
				const frame = payload.toString();
				const asked = ['stay open longest', 'river flows', 'population'].filter((words) => frame.includes(words));
				if (asked.length === 0) return;
				// The earlier messages travel along as well, so only the text of the question itself counts.
				JSON.parse(frame, (_key, value: unknown) => {
					if (typeof value !== 'string') return value;
					for (const words of asked) if (value.includes(words)) left[words] = (left[words] ?? false) || (value.includes(embedId) && value.includes('reference_only'));
					return value;
				});
			})
		);
		const write = async (words: string): Promise<void> => {
			const field = page.getByTestId('tl-field');
			if (!(await field.isVisible())) await page.getByTestId('tl-type').click();
			await expect(field).toBeFocused();
			await page.keyboard.insertText(withMockMarker(words, 'chat_flow_capital'));
		};
		const answered = async (count: number): Promise<void> => {
			await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(count, { timeout: 90_000 });
			await expect(page.getByTestId('tl-msg-assistant').last()).toContainText('Berlin', { timeout: 60_000 });
		};

		await loginToTestAccount(page);
		await installE2EServerContentOverrideGate(page, 'timeline-result-question');
		await page.goto('/dev/timeline?day=day&theme=light');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		const chat = dinner(embedId);
		await storeFinishedChats(page, [chat]);
		await page.goto(`/dev/timeline?day=day&card=${chat.id}&mode=chat&theme=light`);
		const above = page.getByTestId('tl-chat-picture');
		await expect(above).toHaveAttribute('data-made', /.+/, { timeout: 90_000 });
		await settled(page);
		const placeBefore = await above.boundingBox();
		await above.click();
		const own = page.getByTestId('tl-page');
		await expect(own.getByTestId('tl-page-title')).toHaveText('Ten places for dinner by the river', { timeout: 30_000 });
		await picture(page, testInfo, `question-${device.name}-1-page.png`);

		await test.step('asked and closed again, the chat stands where it was', async () => {
			await own.getByTestId('tl-page-talk').click();
			await expect(page.getByTestId('tl-msg-assistant').first()).toBeInViewport();
			await page.getByTestId(device.name === 'phone' ? 'tl-page-pin-close' : 'tl-full-back').last().click();
			await expect(own).toHaveCount(0);
			await settled(page);
			const placeAfter = await above.boundingBox();
			expect(Math.abs((placeAfter?.y ?? Infinity) - (placeBefore?.y ?? 0)), 'pixels it moved meanwhile').toBeLessThanOrEqual(1);
			await above.click();
			await expect(own).toBeVisible();
		});

		await test.step('what is marked goes into the field as a picture', async () => {
			await own.getByTestId('tl-page-pen').click();
			const words = own.getByTestId('tl-page-body').locator('p').first();
			await words.scrollIntoViewIfNeeded();
			const box = await words.boundingBox();
			if (!box) throw new Error('The words of the page are not on the screen');
			await page.mouse.move(box.x + 8, box.y + 12);
			await page.mouse.down();
			await page.mouse.move(box.x + 200, box.y + 12, { steps: 8 });
			await page.mouse.up();
			await expect(own.getByTestId('tl-page-marked')).not.toHaveCount(0);
			await own.getByTestId('tl-page-talk').waitFor({ state: 'detached' });
			await own.getByTestId('tl-page-pen-done').click();
			await own.getByTestId('tl-page-talk').click();
			if (device.name === 'phone') await expect(page.getByTestId('tl-page-pin')).toContainText('Ten places for dinner');
			else await expect(own, 'it stands beside the chat').toBeInViewport();
			await expect(page.getByTestId('tl-msg-assistant').first()).toBeInViewport();
			await picture(page, testInfo, `question-${device.name}-2-talk.png`);
			await page.getByTestId('tl-type').click();
			const mark = page.getByTestId('tl-field').locator('[data-att]');
			await expect(mark).toHaveCount(1);
			const src = await mark.evaluate(async (el: Element) => {
				const img = el instanceof HTMLImageElement ? el : el.querySelector('img');
				const bytes = new Uint8Array(await (await fetch(img?.src ?? '')).arrayBuffer());
				return btoa(bytes.reduce((all, one) => all + String.fromCharCode(one), ''));
			});
			await testInfo.attach(`question-${device.name}-marked-part.png`, { body: Buffer.from(src, 'base64'), contentType: 'image/png' });
			await picture(page, testInfo, `question-${device.name}-3-field.png`);
			// Only the question is sent here: this stack has no place for uploads.
			await page.keyboard.press('ControlOrMeta+a');
			await page.keyboard.press('Delete');
			await expect(mark).toHaveCount(0);
		});

		await test.step('the question names the result, the next one does not', async () => {
			await write('Which of them stay open longest?');
			await page.getByTestId('tl-send').click();
			await expect.poll(() => left['stay open longest'], { timeout: 90_000, message: 'it left, with the result' }).toBe(true);
			await answered(2);
			const question = page.getByTestId('tl-msg-user').last();
			await expect(question).toContainText('stay open longest');
			await expect(question, 'the bubble shows only the words').not.toContainText('Ten places for dinner');
			await picture(page, testInfo, `question-${device.name}-4-answered.png`);
			await write('And which river flows there?');
			await page.getByTestId('tl-send').click();
			await answered(3);
			expect(left['river flows'], 'the next question left without it').toBe(false);
		});

		await test.step('closed before sending: nothing goes along', async () => {
			if (device.name === 'phone') {
				await page.getByTestId('tl-page-pin-show').click();
				await own.getByTestId('tl-page-talk').click();
				await page.getByTestId('tl-page-pin-close').click();
			} else await page.getByTestId('tl-full-back').click();
			await expect(page.getByTestId('tl-page-pin')).toHaveCount(0);
			await expect(own).toHaveCount(0);
			await write('What is its population?');
			await page.getByTestId('tl-send').click();
			await answered(4);
			expect(left.population).toBe(false);
		});
	});
}
