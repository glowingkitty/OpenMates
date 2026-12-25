/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers share CommonJS modules. */
/**
 * A message with a name in it, typed and sent as soon as the page can be used: what leaves the
 * device, how the field ends, and many fresh visits in a row. The answers are recorded ones, the
 * check for personal data is the real one with its on-device model.
 */
import type { ConsoleMessage, Locator, Page, TestInfo, WebSocket } from '@playwright/test';

const { expect } = require('../../helpers/cookie-audit');
const { installE2EServerContentOverrideGate, withMockMarker } = require('../../signup-flow-helpers');

/** The name of a private person: it must never leave the device. The famous one beside it is sent as typed. */
const PRIVATE = ['Jana', 'Wolff'];
export const QUESTION: string = withMockMarker(`${PRIVATE.join(' ')} asks about Albert Einstein: when was he born?`, 'chat_flow_capital', 'instant');
const VISITS = 20;
/** The first check loads the model. */
export const CHECKED_MS = 90_000;
/** A job of the test machines is ended after 20 minutes and then reports nothing, so a test ends before. */
export const VISITS_MS = 18 * 60_000;

export interface Watch {
	/** Frames with the question as the server gets it: the name has to be hidden in them. */
	sent: number;
	/** Those of them in which a stand-in is in the place of the private name. */
	replaced: number;
	/** Frames that hold any part of the private name. */
	named: number;
	/** Checks that did not finish, by the name of their reason. */
	unfinished: string[];
}

export function watch(page: Page): Watch {
	const seen: Watch = { sent: 0, replaced: 0, named: 0, unfinished: [] };
	page.on('websocket', (socket: WebSocket) =>
		socket.on('framesent', ({ payload }: { payload: string | Buffer }) => {
			const words = payload.toString();
			if (words.includes('born?')) {
				seen.sent += 1;
				if (/\[PERSON_NAME_[^\]]*\][^"]* asks about Albert Einstein/.test(words)) seen.replaced += 1;
			}
			if (PRIVATE.some((part) => words.includes(part))) seen.named += 1;
		})
	);
	page.on('console', (message: ConsoleMessage) => {
		if (message.text().includes('the privacy check did not finish')) seen.unfinished.push(message.text());
	});
	return seen;
}

/** The question has left the device, each time with a stand-in for the private name and never with a part of it. */
export function expectHidden(seen: Watch): void {
	expect(seen.sent, 'the question has left the device').toBeGreaterThan(0);
	expect(seen.replaced, 'the name was replaced each time').toBe(seen.sent);
	expect(seen.named, 'the name has not left the device').toBe(0);
}

/** Opens the page and sends as soon as the field can be used. */
export async function openAndSend(page: Page, base = ''): Promise<void> {
	await page.goto(`${base}/dev/timeline?day=day&theme=light`);
	await writeAndSend(page);
}

export async function writeAndSend(page: Page): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.insertText(QUESTION);
	await expect(field).toHaveText(QUESTION);
	await page.getByTestId('tl-send').click();
}

export const refused = (page: Page): Locator => page.getByTestId('tl-not-sent');

/** The field gives the words up only when the message has gone out. */
export async function outcome(page: Page, withinMs = CHECKED_MS): Promise<'sent' | 'refused'> {
	let now: 'sent' | 'refused' | 'waiting' = 'waiting';
	await expect
		.poll(
			async () => {
				if (await refused(page).isVisible()) return (now = 'refused');
				const field = page.getByTestId('tl-field');
				const empty = (await field.count()) === 0 || !(await field.innerText()).includes('born?');
				return (now = empty ? 'sent' : 'waiting');
			},
			{ timeout: withinMs, message: 'the message goes out or is refused' }
		)
		.not.toBe('waiting');
	return now as 'sent' | 'refused';
}

type Marked = Window & { __sendSteps?: string[] };

/** Every step the app's own send path reports, with its time since the page was opened; names only. */
async function markSteps(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const steps: string[] = ((window as Marked).__sendSteps = []);
		let last: { step?: string } | undefined;
		Object.defineProperty(window, '__openmatesLastSendDebug', {
			configurable: true,
			get: () => last,
			set: (value: { step?: string }) => {
				last = value;
				steps.push(`${Math.round(performance.now())} ${value?.step}`);
			}
		});
	});
}

const stepsSoFar = (page: Page): Promise<string[]> => page.evaluate(() => (window as Marked).__sendSteps ?? []);

export async function manyVisits(page: Page, testInfo: TestInfo, name: string, base = ''): Promise<void> {
	const seen = watch(page);
	const visits: { visit: number; outcome: string; ms: number; unfinished: number; steps: string[] }[] = [];
	await markSteps(page);
	await installE2EServerContentOverrideGate(page, `timeline-${name}`);
	try {
		for (let visit = 1; visit <= VISITS; visit++) {
			seen.unfinished.length = 0;
			const before = seen.sent;
			await openAndSend(page, base);
			const from = Date.now();
			const mark = async (ended: string): Promise<void> => {
				visits.push({ visit, outcome: ended, ms: Date.now() - from, unfinished: seen.unfinished.length, steps: await stepsSoFar(page) });
			};
			const ended = await outcome(page).catch(async (error: unknown) => {
				await mark('no end');
				throw error;
			});
			await mark(ended);
			if (ended === 'sent') await expect.poll(() => seen.sent, { message: `visit ${visit}: the question has left the device` }).toBeGreaterThan(before);
		}
	} finally {
		// Also when a visit ends the test, so that the visits before it can be read.
		await testInfo.attach(`${name}.json`, { body: JSON.stringify(visits, null, 1), contentType: 'application/json' });
	}
	await testInfo.attach(`${name}-last.png`, { body: await page.screenshot(), contentType: 'image/png' });
	expect(visits, 'every visit was made').toHaveLength(VISITS);
	expect(visits.filter((v) => v.outcome !== 'sent').map((v) => v.visit), 'no visit is refused').toEqual([]);
	expectHidden(seen);
}

