/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): the "Next" section with a real planned workflow run, a real
 * task with a due date and three real reminders of a signed-in test account. Order, time and source
 * label of every card, level rows, where a tap leads, and that a source that fails is named while the others
 * still show. The strip above the input names the soonest one while Next is out of view.
 * Attaches `next-<theme>.png` (phone), `L_next-<theme>.png` (laptop) and the same with `strip`.
 */
export {};
import type { Page, Route } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { attachShot, openTimeline, shootState } = require('./helpers/shoot-state');
const { FLOW_TITLE, LONG_FLOW_TITLE, PROJECT_NAME, seedNext } = require('./helpers/seed-projects-tasks-workflows');

const { email, password, otpKey } = getTestAccount();

// A retry would seed the same account a second time and prove nothing new.
test.describe.configure({ retries: 0 });
// CLI chat sends wait for a recovery job, which the isolated stack only runs in this epoch.
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-next.spec.ts'));

// contract-test: tooling
test('timeline: Next shows what is really planned and leads there', async ({ page }: { page: Page }) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (e) => {
		pageErrors.push(e.message.slice(0, 300));
		console.log(`[page error] ${(e.stack ?? e.message).slice(0, 900)}`);
	});
	const seed = await seedNext(page);

	const card = (id: string) => page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`);
	const flow = card(`next-wf-${seed.workflowId}`);
	const task = card(`next-task-${seed.taskId}`);
	const inChat = card(`next-rem-${seed.chatReminderId}`);
	const loose = card(`next-rem-${seed.looseReminderId}`);
	const all = page.locator('[data-testid="tl-card"][data-state="next"]');

	const ready = async (): Promise<void> => {
		await expect(all).toHaveCount(6, { timeout: 60_000 });
		await expect(flow).toContainText(FLOW_TITLE);
		await expect(flow.getByTestId('tl-card-origin')).toHaveText('Workflow, every day');
		await expect(task).toContainText('Order the worktop');
		await expect(task.getByTestId('tl-card-origin')).toHaveText('Task');
		await expect(inChat).toContainText('Call the plumber back');
		await expect(inChat).toContainText('You wanted a reminder');
		await expect(inChat.getByTestId('tl-card-origin')).toHaveText('Reminder');
		await expect(loose).toContainText('Water the plants');
		await expect(card(`next-rem-${seed.wordReminderId}`)).toContainText('Weihnachtsgeschenkverpackungsstation');
		// A clock time within the week, the date alone for a task that is due on a day.
		for (const c of [flow, inChat, loose]) await expect(c.getByTestId('tl-card-when')).toHaveText(/^([A-Z][a-z]{2} )?\d{1,2}:\d{2}$/);
		await expect(task.getByTestId('tl-card-when')).toHaveText(/^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2,3}$/);
		// Soonest first.
		const times = await all.evaluateAll((els: Element[]) => els.map((el) => Number(el.getAttribute('data-time'))));
		expect(times.every((t: number) => t > 0)).toBe(true);
		expect(times).toEqual([...times].sort((a, b) => a - b));
		await expect(page.getByTestId('tl-next-error')).toHaveCount(0);
		// Neighbours in a row have different numbers of text lines; their pictures still start level.
		const boxes = await all.evaluateAll((els: Element[]) =>
			els.map((el) => {
				const pic = (el.querySelector('.pic') as HTMLElement).getBoundingClientRect();
				return { left: pic.left, top: pic.top, height: pic.height };
			})
		);
		let pairs = 0;
		boxes.forEach((a, i) => {
			const b = boxes[i + 1];
			if (!b || b.left <= a.left) return;
			pairs++;
			expect(Math.abs(a.top - b.top), `cards ${i} and ${i + 1} of a row`).toBeLessThanOrEqual(1);
		});
		expect(pairs).toBeGreaterThan(0);
		// The time lies over the picture; the words of a card without a real picture end above it.
		const words = await all.evaluateAll((els: Element[]) =>
			els.flatMap((el) => {
				const heading = el.querySelector('[data-testid="tl-drawn"] .dp-say .dp-hd');
				const label = el.querySelector('[data-testid="tl-card-when"]');
				if (!heading || !label) return [];
				const pic = (el.querySelector('.pic') as HTMLElement).getBoundingClientRect();
				const box = heading.getBoundingClientRect();
				return [{ text: heading.textContent, above: label.getBoundingClientRect().top - box.bottom, inside: box.top - pic.top, wide: heading.scrollWidth - heading.clientWidth }];
			})
		);
		expect(words.length, 'cards that show their words').toBeGreaterThanOrEqual(3);
		for (const w of words) {
			expect(w.above, `"${w.text}" ends above the time`).toBeGreaterThanOrEqual(0);
			expect(w.inside, `"${w.text}" starts inside the picture`).toBeGreaterThanOrEqual(0);
			expect(w.wide, `"${w.text}" is not cut at the side`).toBeLessThanOrEqual(0);
		}
		// The steps are read after the workflow itself.
		// The picture of the title fades into the one with the steps, so for a moment there are two.
		await expect(flow.getByTestId('tl-drawn').filter({ hasText: 'Forecast' })).toBeVisible({ timeout: 30_000 });
		await expect(flow.getByTestId('tl-drawn')).toHaveCount(1);
		// So do the points of a page: those without room are not shown.
		const points = await all.evaluateAll((els: Element[]) =>
			els.flatMap((el) => {
				const label = el.querySelector('[data-testid="tl-card-when"]')?.getBoundingClientRect();
				const page = el.querySelector('[data-testid="tl-drawn"]:not(.dp-table, .dp-code) .dp-page')?.getBoundingClientRect();
				if (!label || !page) return [];
				const shown = [...el.querySelectorAll('.dp-row')].map((row) => row.getBoundingClientRect()).filter((row) => row.height > 0 && row.left < page.right);
				return [{ count: shown.length, above: Math.min(...shown.map((row) => label.top - row.bottom)) }];
			})
		);
		expect(points.length, 'cards that show their steps').toBeGreaterThan(0);
		for (const p of points) {
			expect(p.count, 'steps to read').toBeGreaterThan(0);
			expect(p.above, 'the steps end above the time').toBeGreaterThanOrEqual(0);
		}
		await all.first().scrollIntoViewIfNeeded();
	};
	// ── Until its steps are read, a workflow shows its title in the picture: the time must not cover it ──
	const long = card(`next-wf-${seed.longWorkflowId}`);
	const stepsUrl = (url: URL): boolean => url.pathname.endsWith(`/v1/workflows/${seed.longWorkflowId}`);
	for (const [name, size] of Object.entries({ iphone: { width: 390, height: 844 }, laptop: { width: 1280, height: 800 } })) {
		let release = (): void => undefined;
		const held = new Promise<void>((done) => (release = done));
		await page.route(stepsUrl, async (route: Route) => {
			await held;
			await route.continue();
		});
		await page.setViewportSize(size);
		await openTimeline(page, 'day=day&theme=light', 'tl-card');
		const words = long.getByTestId('tl-drawn');
		await expect(words).toContainText(LONG_FLOW_TITLE.slice(0, 20), { timeout: 60_000 });
		await long.scrollIntoViewIfNeeded();
		const label = await long.getByTestId('tl-card-when').boundingBox();
		const title = await words.evaluate((el: HTMLElement) => {
			const heading = el.querySelector('.dp-say .dp-hd');
			if (!heading) return null;
			const box = heading.getBoundingClientRect();
			return { bottom: box.bottom, above: box.top - el.getBoundingClientRect().top, wide: heading.scrollWidth - heading.clientWidth };
		});
		if (!label || !title) throw new Error('The workflow shows no title or no time in its picture');
		await attachShot(page, `${name === 'laptop' ? 'L_' : ''}long-workflow`);
		expect(title.bottom, 'the title of the workflow ends above the time').toBeLessThanOrEqual(label.y);
		expect(title.above, 'the title starts inside the picture').toBeGreaterThanOrEqual(0);
		expect(title.wide, 'the title is not cut at the side').toBeLessThanOrEqual(0);
		release();
		await expect(words.filter({ hasText: 'Forecast' })).toBeVisible({ timeout: 30_000 });
		await page.unroute(stepsUrl);
	}

	await shootState(page, 'next', 'day=day', 'tl-card', ready);
	await shootState(page, 'L_next', 'day=day', 'tl-card', ready);

	// ── The strip above the input: the soonest plan while Next is out of view ──
	const strip = page.getByTestId('tl-next-strip');
	const toTop = (): Promise<void> =>
		page.getByTestId('tl-scroll').evaluate((el: HTMLElement) => {
			el.scrollTo({ top: 0, behavior: 'instant' });
		});
	// This account has a single chat, so only a low screen leaves Next out of view.
	const low = { iphone: { width: 390, height: 480 }, ipad: { width: 820, height: 480 }, laptop: { width: 1280, height: 480 } };
	for (const [name, size] of Object.entries(low)) {
		for (const theme of ['light', 'dark']) {
			await page.setViewportSize(size);
			await openTimeline(page, `day=day&theme=${theme}`, 'tl-card');
			await expect(all).toHaveCount(6, { timeout: 60_000 });
			// The list first places itself at Now, and once more when the steps make a picture change.
			await expect(strip).toBeAttached();
			await expect(flow.getByTestId('tl-drawn').filter({ hasText: 'Forecast' })).toBeAttached({ timeout: 30_000 });
			await toTop();
			await expect(strip).toHaveAttribute('data-folded', 'false');
			await expect(strip).toHaveCSS('opacity', '1');
			const soonest = await all.first().getAttribute('data-card-id');
			await expect(strip).toHaveAttribute('data-card', soonest ?? '');
			await expect(strip).toContainText((await all.first().getByTestId('tl-card-when').innerText()).trim());
			await expect(page.getByTestId('tl-next-strip-more')).toHaveText('+5');
			const aside = await page.getByTestId('tl-next-strip-more').evaluate((el: HTMLElement) => {
				const words = document.createRange();
				words.selectNodeContents(el);
				const [text, button] = [words.getBoundingClientRect(), el.getBoundingClientRect()];
				return Math.abs((text.left + text.right) / 2 - (button.left + button.right) / 2);
			});
			expect(aside, 'the number stands in the middle of its button').toBeLessThanOrEqual(1);
			// The small picture names the plan, not a step inside it.
			await expect(strip.getByTestId('tl-card-pic')).toContainText('Rain check');
			// It has its own room: no part of the list lies below it.
			const list = await page.getByTestId('tl-scroll').boundingBox();
			const box = await strip.boundingBox();
			if (!list || !box) throw new Error('The list or the strip is not on the screen');
			expect(box.y, 'the list ends where the strip begins').toBeGreaterThanOrEqual(list.y + list.height - 1);
			expect(box.y + box.height, 'the strip is on the screen').toBeLessThanOrEqual(size.height);
			// The line on the left ends above it, or stands beside it on a wide screen.
			const line = await page.getByTestId('tl-rail').boundingBox();
			if (!line) throw new Error('The line on the left is not on the screen');
			if (line.x + line.width > box.x) expect(line.y + line.height, 'the line on the left ends above the strip').toBeLessThanOrEqual(box.y);
			else expect(name, 'only a wide screen has room beside the strip').toBe('laptop');
			await attachShot(page, `${{ iphone: '', ipad: 'T_', laptop: 'L_' }[name]}strip-${theme}`);
		}
		// "+5" leads to Next in the list; there the strip is no longer needed.
		await page.getByTestId('tl-next-strip-more').click();
		await expect(strip).toHaveAttribute('data-folded', 'true');
		await expect(strip).toHaveCSS('opacity', '0');
		await expect(all.first()).toBeInViewport();
		await toTop();
		await expect(strip).toHaveAttribute('data-folded', 'false');
	}
	await page.setViewportSize({ width: 390, height: 844 });

	// ── A tap opens the real thing ──
	await flow.click();
	await expect(page.getByTestId('tl-workflow')).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId('tl-workflow')).toContainText(FLOW_TITLE);
	await openTimeline(page, 'day=day&theme=light', 'tl-card');
	await task.click({ timeout: 60_000 });
	await expect(page.getByTestId('tl-task-title')).toContainText('Order the worktop', { timeout: 30_000 });
	await openTimeline(page, 'day=day&theme=light', 'tl-card');
	await inChat.click({ timeout: 60_000 });
	await expect(page.getByTestId('tl-card-screen')).toBeVisible({ timeout: 30_000 });
	// Without a chat there is nowhere to go yet, so it must not look like a button.
	await openTimeline(page, 'day=day&theme=light', 'tl-card');
	await expect(loose).toHaveAttribute('role', 'group', { timeout: 60_000 });

	// ── A project page shows only what belongs to it ──
	await openTimeline(page, `project=${encodeURIComponent(PROJECT_NAME)}&day=day&theme=light`, 'tl-card');
	await expect(task).toBeVisible({ timeout: 60_000 });
	await expect(inChat).toBeVisible();
	await expect(flow).toHaveCount(0);
	await expect(loose).toHaveCount(0);
	await expect(strip).toHaveCount(0);

	// ── One source fails: it is named, the others stay ──
	await page.route('**/v1/settings/reminders', (route) => route.fulfill({ status: 503, body: '{}' }));
	await openTimeline(page, 'day=day&theme=light', 'tl-card');
	await expect(page.getByTestId('tl-next-error')).toHaveText('Reminders could not be loaded: HTTP 503', { timeout: 60_000 });
	// The two workflows and the task stay when the reminders cannot be read.
	await expect(all).toHaveCount(3);
	await expect(flow).toBeVisible();
	await expect(task).toBeVisible();

	expect(pageErrors).toEqual([]);
});
