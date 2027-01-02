/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=checks where the header and notices stand, not sound
/**
 * The frame of /dev/timeline with a real signed-in account and the real stack (the answer comes
 * from the committed reply fixture): whole cards with their names, one header at a time, notices
 * centred at the top, and reused parts of the app follow the timeline's own dark look.
 */
export {};
import type { ConsoleMessage, Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
/** Tablets upright and across, and the widths around them where the laptop layout begins. */
const TABLETS = [
	{ width: 744, height: 1133 },
	{ width: 768, height: 1024 },
	{ width: 820, height: 1180 },
	{ width: 834, height: 1194 },
	{ width: 820, height: 1045 },
	{ width: 1024, height: 768 },
	{ width: 1133, height: 744 },
	{ width: 1180, height: 820 }
];
/** Always by day: in the evening and at night the page looks different by itself. */
const TIMELINE = '/dev/timeline?day=day';
/** Notices lie over the header, 14 px from the top, and are never wider than this. */
const NOTICE_TOP = 14;
const NOTICE_WIDTH = 460;

/** Every card, small or large, shows its picture and its name, and no card lies over another one. */
async function expectWholeCards(page: Page): Promise<void> {
	const faults = await page.getByTestId('tl-card').evaluateAll((els: Element[]) => {
		const boxes = els.map((el) => el.getBoundingClientRect());
		const found: string[] = els.length ? [] : ['no card to check'];
		els.forEach((el, i) => {
			const box = boxes[i];
			// The large card has a frame around its picture, and a wider picture on a laptop.
			const flattest = el.hasAttribute('data-hero') ? 2 : 1.7;
			const picture = el.querySelector('.pic')?.getBoundingClientRect();
			const name = el.querySelector('h3')?.getBoundingClientRect();
			if (!picture || !name) found.push(`card ${i}: no picture or name`);
			else if (picture.height < box.width / flattest) found.push(`card ${i}: picture only ${picture.height}px high`);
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

/** After a change of size the ticks shrink or grow for 0.2 s: waits until nothing on the line moves. */
async function lineStandsStill(page: Page): Promise<void> {
	await page.getByTestId('tl-rail').evaluate(async (rail: Element) => {
		const frame = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done));
		// Still in several frames in a row: the page may lay itself out one frame after the resize.
		for (let still = 0; still < 5; ) {
			await frame();
			const moving = rail.getAnimations({ subtree: true });
			still = moving.length ? 0 : still + 1;
			await Promise.allSettled(moving.map((animation) => animation.finished));
		}
	});
}

/** Nothing of the timeline is cut off at the window's edges or lies under the line on the left. */
async function expectInsideWindow(page: Page): Promise<void> {
	// The design leaves 2 px beside the longest tick on a phone, more beside the wider line.
	const phone = (page.viewportSize()?.width ?? 0) < 700;
	await lineAtRest(page, phone ? '0px' : '14px');
	await lineStandsStill(page);
	const lineEnd = await page
		.getByTestId('tl-rail')
		.evaluate((rail: Element) => Math.max(...[...rail.querySelectorAll('i')].map((tick) => tick.getBoundingClientRect().right)));
	console.log(`[line at rest] ${page.viewportSize()?.width} px wide: ends at ${lineEnd} px`);
	const faults = await page.getByTestId('tl-scroll').evaluate((scroller: Element, room: number) => {
		const line = [...document.querySelectorAll('[data-testid="tl-rail"] i')];
		const clear = Math.max(...line.map((tick) => tick.getBoundingClientRect().right));
		const found: string[] = [];
		if (scroller.scrollWidth > scroller.clientWidth) found.push(`content is ${scroller.scrollWidth}px wide`);
		scroller.querySelectorAll('h2, [data-testid="tl-card"]').forEach((el, i) => {
			const box = el.getBoundingClientRect();
			if (box.width === 0) return;
			if (box.right > window.innerWidth - 8) found.push(`${el.tagName} ${i} ends at ${Math.round(box.right)}px`);
			if (box.left < clear + room) found.push(`${el.tagName} ${i} begins at ${Math.round(box.left)}px, the line ends at ${Math.round(clear)}px`);
		});
		return found;
	}, phone ? 2 : 4);
	expect(faults).toEqual([]);
}

/** Beside another app on a tablet: the phone layout, also where it is wider than a phone. */
const SPLIT = [320, 375, 507, 639, 678, 694].map((width) => ({ width, height: 1045 }));

/** Titles without a place to break: a long German word and a web address. */
const LONG_TITLES = [
	'Donaudampfschifffahrtsgesellschaftskapitänswitwenrentenauszahlungsstelle',
	'https://example.org/reisen/portugal/lissabon/unterkunft-mit-balkon-und-blick'
];

/** Gives every card such a title for a moment and measures what would make the page scroll sideways. */
async function expectLongTitlesInside(page: Page): Promise<void> {
	for (const title of LONG_TITLES) {
		const seen = await page.getByTestId('tl-scroll').evaluate((list: Element, long: string) => {
			const texts = [...list.querySelectorAll('h3')].flatMap((h) => [...h.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE));
			const before = texts.map((n) => n.nodeValue);
			const width = list.scrollWidth;
			for (const n of texts) n.nodeValue = long;
			const outside = [...list.querySelectorAll('h3')].filter(
				(h) =>
					// A title that ends in dots is cut on purpose.
					(h.scrollWidth > h.clientWidth + 1 && getComputedStyle(h).textOverflow !== 'ellipsis') ||
					h.getBoundingClientRect().right > window.innerWidth
			).length;
			const found = {
				titles: texts.length,
				outside,
				list: list.scrollWidth - width,
				page: document.documentElement.scrollWidth - window.innerWidth
			};
			texts.forEach((n, i) => (n.nodeValue = before[i]));
			return found;
		}, title);
		expect(seen.titles).toBeGreaterThan(0);
		expect({ ...seen, titles: 0 }).toEqual({ titles: 0, outside: 0, list: 0, page: 0 });
	}
}

/** The current name in the header stands in the middle, whole, outside of the fade. */
async function expectNameWhole(page: Page): Promise<void> {
	const seen = await page.getByTestId('tl-projects-strip').evaluate((strip: Element) => {
		const name = strip.querySelector('[aria-pressed="true"]');
		const inside = strip.getBoundingClientRect();
		const box = name?.getBoundingClientRect();
		if (!box) return null;
		return { left: box.left - inside.left, right: inside.right - box.right };
	});
	expect(seen).not.toBeNull();
	expect(seen?.left).toBeGreaterThanOrEqual(0);
	expect(seen?.right).toBeGreaterThanOrEqual(0);
	expect(Math.abs((seen?.left ?? 0) - (seen?.right ?? 0))).toBeLessThanOrEqual(2);
}

interface Glide {
	/** Painted frames in which the card's own glide was running. */
	frames: number;
	/** The longest stretch in which the page could not paint, in ms. */
	longest: number;
}

/** Watches from the next click on: does the card really glide, or is the page too busy to paint it? */
async function watchGlide(page: Page): Promise<() => Promise<Glide>> {
	await page.evaluate(() => {
		const seen = window as unknown as { __glide?: Promise<{ frames: number; longest: number }> };
		seen.__glide = new Promise((resolve) => {
			let frames = 0;
			let longest = 0;
			const tasks = new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) longest = Math.max(longest, Math.round(entry.duration));
			});
			tasks.observe({ entryTypes: ['longtask'] });
			let end = 0;
			const look = (): void => {
				const gliding = document.getAnimations().some((a) => {
					const pseudo = (a.effect as KeyframeEffect | null)?.pseudoElement ?? '';
					return pseudo.startsWith('::view-transition-group(c-');
				});
				if (gliding) frames += 1;
				if (performance.now() < end) requestAnimationFrame(look);
				else {
					tasks.disconnect();
					resolve({ frames, longest });
				}
			};
			// A notice over the card can hold the click back, so the time starts with the click itself.
			document.addEventListener(
				'click',
				() => {
					end = performance.now() + 1_500;
					requestAnimationFrame(look);
				},
				{ capture: true, once: true }
			);
		});
	});
	return () => page.evaluate(() => (window as unknown as { __glide: Promise<Glide> }).__glide);
}

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(`${name}.png`, { path, contentType: 'image/png' });
}

/** Waits until the cards have glided to their places after a change of page. */
async function pageAtRest(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
		await frame();
		await frame();
		const gliding = document.getAnimations().filter((a) => {
			const on = a.effect instanceof KeyframeEffect ? a.effect.pseudoElement : null;
			return on?.startsWith('::view-transition') ?? false;
		});
		await Promise.allSettled(gliding.map((a) => a.finished));
		await frame();
	});
}

/** Where the line stands once it has moved to its place for the new window size. */
async function lineAtRest(page: Page, left: string): Promise<{ x: number; y: number; height: number }> {
	const line = page.getByTestId('tl-rail');
	await expect(line).toHaveCSS('left', left);
	await line.evaluate((el: Element) => Promise.all(el.getAnimations().map((a) => a.finished)));
	const box = await line.boundingBox();
	if (!box) throw new Error('the line on the left is not on screen');
	return box;
}

/** Raises a notice through the entrance for tests. */
async function notify(page: Page, notice: Record<string, unknown>): Promise<void> {
	await page.waitForFunction(() => sessionStorage.getItem('openmates_e2e_notification_stack_ready') === 'true');
	await page.evaluate((detail) => {
		window.dispatchEvent(new CustomEvent('openmates:e2e:add-notifications', { detail: { notifications: [detail] } }));
	}, notice);
}

/** Closes the front notice until the deck is empty; one that is leaving no longer counts. */
async function dismissAll(page: Page): Promise<void> {
	const front = page.locator('[data-testid="notification-stack-item"][data-stack-depth="0"]:not(.gone)');
	await expect(async () => {
		if (await front.count()) await front.getByTestId('notification-dismiss').click({ timeout: 2_000 });
		await expect(page.getByTestId('notification-stack-item')).toHaveCount(0, { timeout: 1_000 });
	}).toPass({ timeout: 30_000 });
}

/** Phone: a finger resting on the line opens its list; ends without jumping anywhere. */
async function shootLineList(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	const line = page.getByTestId('tl-rail');
	const box = await lineAtRest(page, '0px');
	await page.mouse.move(box.x + 8, box.y + box.height - 8);
	await page.mouse.down();
	const panel = page.getByTestId('tl-rail-panel');
	await expect(panel).toHaveCSS('opacity', '1');
	await expect(panel.getByTestId('tl-rail-day').last()).toBeVisible();
	// With few chats the list ends below its last row (10 px padding), and no row is pulled apart.
	const spare = await panel.evaluate((el: Element) => {
		const last = el.lastElementChild;
		return last ? el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom : null;
	});
	expect(spare).not.toBeNull();
	expect(spare).toBeLessThanOrEqual(12);
	const heights = await panel
		.locator('button')
		.evaluateAll((rows: Element[]) => rows.map((row) => row.getBoundingClientRect().height));
	expect(Math.max(...heights)).toBeLessThanOrEqual(40.5);
	// No notice lies over the list while it is open.
	await notify(page, { message: 'Notice beside the list', duration: 0 });
	const late = page.getByText('Notice beside the list');
	await expect(late).toBeAttached();
	await expect(late).toBeHidden();
	await shoot(page, testInfo, name);
	await line.dispatchEvent('pointercancel');
	await page.mouse.up();
	await expect(panel).toHaveCSS('opacity', '0');
	await expect(late).toBeVisible();
	await dismissAll(page);
}

// contract-test: tooling
test('timeline shell: one header, notices at the top, dark look', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	const skipped: string[] = [];
	// A name that is stored but not shown is a fault, whatever the card says instead.
	const unread: string[] = [];
	page.on('console', (message: ConsoleMessage) => {
		const line = message.text();
		if (line.includes('cards without a name') && !line.includes('unreadable 0')) unread.push(line);
		if (message.text().includes('view transition was skipped')) skipped.push(message.text().slice(0, 300));
	});
	page.on('pageerror', (error: Error) => pageErrors.push(error.message.slice(0, 300)));

	await page.setViewportSize(PHONE);
	// Lets the app's notice stack take notices from this test.
	await installE2EServerContentOverrideGate(page, 'timeline-shell');
	await loginToTestAccount(page);
	await page.goto(TIMELINE);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByTestId('tl-draw-error')).toHaveCount(0);
	const card = page.getByTestId('tl-card');

	await test.step('a new chat becomes a card; the notice stands centred at the top', async () => {
		const before = await card.count();
		// Watches every change: a new chat never looks finished before its first answer, and never untitled.
		await page.evaluate(() => {
			const seen = window as unknown as { __untitled?: boolean; __sounds?: boolean; __runningNames: string[] };
			seen.__runningNames = [];
			new MutationObserver(() => {
				if (document.querySelector('[data-testid="tl-notices"]')?.textContent?.includes('Sounds are on')) seen.__sounds = true;
				for (const el of document.querySelectorAll('[data-testid="tl-card"]')) {
					if (/Untitled chat|New chat/.test(el.textContent ?? '') || el.hasAttribute('data-name-unread')) seen.__untitled = true;
					const name = el.getAttribute('data-state') === 'running' ? el.querySelector('h3')?.textContent?.trim() : undefined;
					if (name && !seen.__runningNames.includes(name)) seen.__runningNames.push(name);
				}
			}).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
		});
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field')).toBeFocused();
		await page.keyboard.insertText(withMockMarker('What is the capital of Germany?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect.poll(() => card.count(), { timeout: 30_000 }).toBeGreaterThan(before);
		await page.waitForFunction(() => sessionStorage.getItem('openmates_e2e_notification_stack_ready') === 'true');
		await page.evaluate(() => {
			const detail = { notifications: [{ title: 'Report saved', message: 'Thank you', duration: 20_000 }] };
			window.dispatchEvent(new CustomEvent('openmates:e2e:add-notifications', { detail }));
		});
		const notice = page.getByTestId('notification-stack');
		await expect(notice).toBeVisible();
		const place = await notice.evaluate((el: Element) => {
			const box = el.getBoundingClientRect();
			return { top: box.top, centre: box.left + box.width / 2, width: box.width };
		});
		await shoot(page, testInfo, 'notice-phone');
		expect(Math.abs(place.top - NOTICE_TOP)).toBeLessThanOrEqual(1);
		expect(place.width).toBeLessThanOrEqual(NOTICE_WIDTH);
		expect(Math.abs(place.centre - PHONE.width / 2)).toBeLessThanOrEqual(2);
	});

	await test.step('the finished chat is a whole card', async () => {
		const done = page.locator('[data-testid="tl-card"][data-state="done"]').first();
		await expect(done).toBeAttached({ timeout: 90_000 });
		// An older finished chat may be there too: the new one has to be through as well.
		await expect(page.locator('[data-testid="tl-card"][data-state="running"]')).toHaveCount(0, { timeout: 90_000 });
		await expect(done).not.toContainText(/Untitled chat|New chat/);
		// The app's older hint about sounds does not belong here.
		expect(await page.evaluate(() => (window as unknown as { __sounds?: boolean }).__sounds === true)).toBe(false);
		// The large card has no tick; small cards get one only when their last question is answered.
		await expect(page.getByTestId('tl-stage').locator('[data-testid="tl-card"][data-hero="true"] .tick')).toHaveCount(0);
		expect(
			await page.evaluate(() => (window as unknown as { __untitled?: boolean }).__untitled === true)
		).toBe(false);
		// Until the chat has its name, its title line stays empty: the question is the picture.
		const runningNames = await page.evaluate(() => (window as unknown as { __runningNames: string[] }).__runningNames);
		console.log(`[running names] ${JSON.stringify(runningNames)}`);
		expect(runningNames.filter((name: string) => name.startsWith('What is the capital'))).toEqual([]);
		await expect(page.locator('[data-testid="tl-card"][data-name-unread]')).toHaveCount(0);
		expect(unread).toEqual([]);
	});

	await test.step('no link leads to the unbuilt night or call', async () => {
		for (const link of ['day=night', 'day=morning', 'day=evening', 'day=day&call=1']) {
			await page.goto(`/dev/timeline?${link}`);
			await expect(card.first(), link).toBeVisible({ timeout: 60_000 });
			await expect(page.getByTestId('tl-not-built'), link).toHaveCount(0);
			await expect(page.getByTestId('tl-profile'), link).toBeVisible();
			await expect(page.getByTestId('tl-mic'), link).toBeVisible();
		}
		for (const which of ['morning', 'evening']) {
			await page.goto(`/dev/timeline?day=day&summary=${which}`);
			await expect(page.getByTestId('tl-summary'), which).toHaveAttribute('data-which', which, { timeout: 60_000 });
			await expect(page.getByTestId('tl-not-built'), which).toHaveCount(0);
			await page.getByTestId('tl-summary-back').click();
			await expect(page.getByTestId('tl-summary'), which).toHaveCount(0);
			await expect(card.first(), which).toBeVisible({ timeout: 60_000 });
		}
		await page.goto(TIMELINE);
		await expect(card.first()).toBeVisible({ timeout: 60_000 });
	});

	await test.step('the conversation opens from its handle and closes again', async () => {
		const drawer = page.getByTestId('tl-conversation');
		await expect(drawer).toHaveCount(0);
		await page.getByTestId('tl-conversation-handle').click();
		await expect(drawer).toBeVisible();
		await page.getByTestId('tl-conversation-grab').click();
		await expect(drawer).toHaveCount(0);
	});

	await test.step('the line on the left has one strong tick per heading', async () => {
		const headings = await page.getByTestId('tl-scroll').evaluate((el: Element) => el.querySelectorAll('[data-label]:not(.bare)').length);
		const ticks = await page.getByTestId('tl-rail').evaluate((el: Element) => ({
			strong: el.querySelectorAll('i.d').length,
			current: el.querySelectorAll('i.on1').length
		}));
		expect(ticks.strong).toBe(headings);
		expect(ticks.current).toBeLessThanOrEqual(1);
	});

	await test.step('the list beside the line names its days and fills the room it has', async () => {
		await page.setViewportSize(LAPTOP);
		const line = page.getByTestId('tl-rail');
		const panel = page.getByTestId('tl-rail-panel');
		const box = await lineAtRest(page, '14px');
		for (const [place, y] of [
			['top', box.y + 80],
			['bottom', box.y + box.height - 8]
		] as const) {
			await page.mouse.move(box.x + 8, y);
			await expect(panel).toHaveCSS('opacity', '1');
			if (place === 'bottom') {
				await expect(panel.locator('button.sel')).toHaveCount(1);
				await expect(panel.locator('button').last()).toHaveClass(/\bsel\b/);
			}
			// The highlight fades from row to row: the picture shows where it ends up.
			await panel.evaluate((el: Element) =>
				Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished))
			);
			const list = await panel.evaluate((el: Element) => {
				const rows = [...el.querySelectorAll('button')];
				const inside = el.getBoundingClientRect();
				return {
					first: rows[0]?.dataset.testid,
					rows: rows.length,
					headings: el.querySelectorAll('[data-testid="tl-rail-day"]').length,
					all: el.classList.contains('few'),
					room: Math.floor((el.clientHeight - 20) / 34),
					lowest: Math.min(...rows.map((row) => row.getBoundingClientRect().height)),
					overflow: rows.some((row) => row.getBoundingClientRect().bottom > inside.bottom + 1)
				};
			});
			// "Earlier months" is always the first row, wherever the pointer is. Nothing runs, so there is no Now.
			expect(list.first).toBe('tl-rail-months');
			await expect(panel.locator('[data-testid="tl-rail-day"][data-day="now"]')).toHaveCount(0);
			expect(list.overflow).toBe(false);
			expect(list.lowest).toBeGreaterThanOrEqual(30);
			// Everything fits: every heading of the timeline is in the list.
			const strong = await line.evaluate((el: Element) => el.querySelectorAll('i.d').length);
			if (list.all || list.rows < list.room) expect(list.headings).toBe(strong);
			await shoot(page, testInfo, `line-list-${place}`);
		}
		// Something passes over the line while the mouse rests on it: the list is there afterwards.
		// A page at rest gets no events, so the mouse goes one pixel; the page never hears of that move.
		const rest = { x: box.x + 8, y: box.y + box.height - 8 };
		const passing = await line.evaluateHandle((el: Element) => {
			const seen: string[] = [];
			const note = (e: Event): void => void seen.push(e.type);
			const still = (e: Event): void => e.stopImmediatePropagation();
			el.addEventListener('pointerleave', note);
			el.addEventListener('pointerenter', note);
			window.addEventListener('pointermove', still, true);
			const cover = document.createElement('div');
			cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
			document.body.append(cover);
			return {
				seen,
				uncover: () => cover.remove(),
				stop: () => {
					el.removeEventListener('pointerleave', note);
					el.removeEventListener('pointerenter', note);
					window.removeEventListener('pointermove', still, true);
				}
			};
		});
		await page.mouse.move(rest.x, rest.y - 1);
		await expect.poll(() => passing.evaluate((p) => p.seen)).toEqual(['pointerleave']);
		await passing.evaluate((p) => p.uncover());
		await page.mouse.move(rest.x, rest.y);
		await expect.poll(() => passing.evaluate((p) => p.seen)).toEqual(['pointerleave', 'pointerenter']);
		// Longer than the list waits before it closes.
		await passing.evaluate(() => new Promise((done) => setTimeout(done, 600)));
		expect(await passing.evaluate((p) => p.seen)).toEqual(['pointerleave', 'pointerenter']);
		await passing.evaluate((p) => p.stop());
		await expect(panel).toHaveClass(/(^| )on( |$)/);
		// The list appears in its place. It must not slide there over the line when the window changes.
		await expect(panel).toHaveCSS('transition-property', 'opacity, transform');
		await page.mouse.move(LAPTOP.width / 2, LAPTOP.height / 2);
		await expect(panel).toHaveCSS('opacity', '0');
		await page.setViewportSize(PHONE);
		await shootLineList(page, testInfo, 'line-list-phone-light');
	});

	await test.step('"Earlier months" opens the months; a tap on a month returns to the timeline', async () => {
		for (const [device, size, left] of [
			['phone', PHONE, '0px'],
			['laptop', LAPTOP, '14px']
		] as const) {
			await page.setViewportSize(size);
			const box = await lineAtRest(page, left);
			const months = page.getByTestId('tl-rail-months');
			await page.mouse.move(box.x + 8, box.y + box.height / 2);
			if (device === 'phone') await page.mouse.down();
			await expect(page.getByTestId('tl-rail-panel')).toHaveCSS('opacity', '1');
			if (device === 'phone') {
				await page.mouse.move(box.x + 8, box.y + 2);
				await expect(months).toHaveClass(/sel/);
				await page.mouse.up();
			} else await months.click();
			await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'months');
			const month = page.getByTestId('tl-month').first();
			await expect(month).toBeVisible();
			await expect(page.getByTestId('tl-month-count').first()).toHaveText(/^\d+ things? done$/);
			await pageAtRest(page);
			// The pictures fill the wall: the first tile is large and its picture is as large as the tile.
			const first = await month.evaluate((wall: Element) => {
				const size = (el: Element | null) => {
					const box = el?.getBoundingClientRect();
					return { width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0) };
				};
				return { wall: size(wall), tile: size(wall.querySelector('.mt')), picture: size(wall.querySelector('.mt .pic')) };
			});
			expect(first.tile.width).toBeGreaterThanOrEqual(first.wall.width / 3 - 4);
			expect(first.tile.height).toBeGreaterThan(first.tile.width / 4);
			expect(first.picture).toEqual(first.tile);
			await shoot(page, testInfo, `months-${device}`);
			await month.click();
			await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'timeline');
		}
		await page.mouse.move(LAPTOP.width / 2, LAPTOP.height / 2);
	});

	for (const [device, size] of [
		['phone', PHONE],
		['laptop', LAPTOP]
	] as const) {
		await test.step(`an opened card has the only header (${device})`, async () => {
			await page.setViewportSize(size);
			await expect(page.getByTestId('tl-top')).toBeVisible();
			await card.last().scrollIntoViewIfNeeded();
			await expectInsideWindow(page);
			await expectWholeCards(page);
			await shoot(page, testInfo, `timeline-${device}`);
			const glide = await watchGlide(page);
			await card.last().click();
			await expect(page.getByTestId('tl-card-screen')).toBeVisible();
			const seen = await glide();
			console.log(`[glide] ${device} open ${JSON.stringify({ ...seen, skipped })}`);
			await expect(page.getByTestId('tl-top')).toHaveCount(0);
			await expect(page.getByTestId('tl-back')).toHaveCount(1);
			// A named card behind the open one would be painted on top of it during its animations.
			const namesBehind = await card.evaluateAll((els: Element[]) =>
				els.map((el) => getComputedStyle(el).getPropertyValue('view-transition-name'))
			);
			expect(namesBehind.length).toBeGreaterThan(0);
			expect(namesBehind.every((name: string) => name === 'none')).toBe(true);
			await shoot(page, testInfo, `card-${device}`);
			const glideBack = await watchGlide(page);
			await page.getByTestId('tl-back').click();
			await expect(page.getByTestId('tl-card-screen')).toBeHidden();
			const back = await glideBack();
			await testInfo.attach(`glide-${device}.json`, {
				body: JSON.stringify({ open: seen, close: back, skipped }),
				contentType: 'application/json'
			});
			console.log(`[glide] ${device} close ${JSON.stringify({ ...back, skipped })}`);
			await expect(page.getByTestId('tl-top')).toBeVisible();
		});
	}

	await test.step('chats finished on an earlier visit are in their days, and nothing stands under Now', async () => {
		await expect(page.getByTestId('tl-card').first()).toBeVisible();
		await expect(page.locator('[data-testid="tl-card"][data-hero="true"]')).toHaveCount(0);
		await expect(page.locator('[data-testid="tl-scroll"] h2.nowh').first()).toHaveText('');
	});

	await test.step('on every tablet and split view width the cards are whole and clear of the line', async () => {
		// The app's own notices would cover the cards in the pictures.
		await dismissAll(page);
		for (const size of [...TABLETS, ...SPLIT, PHONE]) {
			await page.setViewportSize(size);
			await expectInsideWindow(page);
			await expectWholeCards(page);
			await expectLongTitlesInside(page);
			await expectNameWhole(page);
			await shoot(page, testInfo, `tablet-${size.width}x${size.height}`);
		}
	});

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

	await test.step('a notice waits while the report form or the conversation is open and shows afterwards', async () => {
		const stack = page.getByTestId('notification-stack');
		const sheet = page.getByTestId('tl-report-sheet');
		await page.getByTestId('tl-menu').click();
		await page.getByTestId('tl-view-timeline').click();
		for (const [device, size] of [
			['phone', PHONE],
			['laptop', LAPTOP]
		] as const) {
			await page.setViewportSize(size);
			await card.last().click();
			await expect(page.getByTestId('tl-card-screen')).toBeVisible();
			await page.getByTestId('tl-more').click();
			await page.getByTestId('tl-menu-report').click();
			await expect(sheet).toBeVisible();
			await notify(page, { title: 'Report saved', message: `Notice on the ${device}`, duration: 2_000 });
			const notice = page.getByText(`Notice on the ${device}`);
			await expect(notice).toBeAttached();
			await expect(notice).toBeHidden();
			// Longer than its own time: it must wait, not run out unseen.
			// playwright-determinism: allow (the elapsed time itself is what is checked)
			await page.waitForTimeout(3_000);
			await expect(notice).toBeAttached();
			await expect(notice).toBeHidden();
			await shoot(page, testInfo, `report-with-notice-${device}`);

			await page.getByTestId('tl-report-close').click();
			await expect(sheet).toHaveCount(0);
			await expect(notice).toBeVisible();
			await shoot(page, testInfo, `notice-after-report-${device}`);
			await expect(notice).toHaveCount(0, { timeout: 10_000 });
			await page.getByTestId('tl-back').click();
			await expect(page.getByTestId('tl-card-screen')).toBeHidden();
		}

		// The pulled-up conversation holds notices back as well.
		const late = page.getByText('Notice beside the conversation');
		await page.getByTestId('tl-conversation-handle').click();
		await expect(page.getByTestId('tl-conversation')).toBeVisible();
		await notify(page, { message: 'Notice beside the conversation', duration: 5_000 });
		await expect(late).toBeAttached();
		await expect(late).toBeHidden();
		await page.getByTestId('tl-conversation-grab').click();
		await expect(late).toBeVisible();

		// A question of a call is never held back.
		await card.last().click();
		await page.getByTestId('tl-more').click();
		await page.getByTestId('tl-menu-report').click();
		await expect(sheet).toBeVisible();
		await notify(page, { message: 'Question of a call', duration: 0, dedupeKey: 'voice-call-privacy' });
		await expect(stack.getByText('Question of a call')).toBeVisible();
	});

	await test.step('the dark look reaches reused parts of the app', async () => {
		const fontColour = (): Promise<string> =>
			page
				.getByTestId('tl-ready')
				.evaluate((el: Element) => getComputedStyle(el).getPropertyValue('--color-font-primary').trim());
		const light = await fontColour();
		await page.goto(`${TIMELINE}&theme=dark`);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-theme', 'dark');
		expect(await fontColour()).not.toBe(light);
		await shoot(page, testInfo, 'timeline-laptop-dark');
		await page.setViewportSize(PHONE);
		await shootLineList(page, testInfo, 'line-list-phone-dark');
		await page.setViewportSize(LAPTOP);
	});

	expect(unread).toEqual([]);
	expect(pageErrors).toEqual([]);
});
