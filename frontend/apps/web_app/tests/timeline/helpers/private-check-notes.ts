/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * What a page said while private details were looked for: the browser's own messages, its workers and
 * everything it sent. With `silentModel` the on-device model never answers; `sendWhileSilent` presses
 * send in just that state and watches that the message does not go out. For invented test texts only.
 */
import type { Page, Request, TestInfo, WebSocket, Worker } from '@playwright/test';

const { expect } = require('@playwright/test');
const { withMockMarker } = require('../../signup-flow-helpers');

const ANSWER_MS = 5_000;
/** Longer than the detector's own limits for loading (180 s) and for one text (60 s). */
const WATCHED_MS = 260_000;

export interface Notes {
	said: string[];
	/** Everything the page sent, on its connection and as requests. */
	sent: string[];
}

export function takeNotes(page: Page): Notes {
	const notes: Notes = { said: [], sent: [] };
	const start = Date.now();
	const say = (words: string): number => notes.said.push(`${((Date.now() - start) / 1000).toFixed(1)}s ${words}`);
	page.on('console', (message) => say(`[${message.type()}] ${message.text().slice(0, 600)}`));
	page.on('pageerror', (error) => say(`[page error] ${error.message.slice(0, 600)}`));
	page.on('crash', () => say('[crash] the page is gone'));
	page.on('worker', (worker: Worker) => {
		say(`[worker started] ${worker.url()}`);
		worker.on('close', () => say(`[worker ended] ${worker.url()}`));
	});
	page.on('requestfailed', (request: Request) => say(`[request failed] ${request.url()} ${request.failure()?.errorText ?? ''}`));
	page.on('request', (request: Request) => {
		const body = request.postData();
		if (body) notes.sent.push(body);
	});
	page.on('websocket', (socket: WebSocket) => socket.on('framesent', ({ payload }) => notes.sent.push(payload.toString())));
	return notes;
}

/** Whether each worker still answers; one that is busy in a long calculation does not. */
async function workersNow(page: Page): Promise<string[]> {
	return Promise.all(
		page.workers().map(async (worker) => {
			const late = new Promise<string>((resolve) => setTimeout(() => resolve('no answer in 5 s'), ANSWER_MS));
			const answer = worker.evaluate(() => 'answers').catch((error: Error) => error.message.slice(0, 200));
			return `${worker.url()}: ${await Promise.race([answer, late])}`;
		})
	);
}

export async function keepNotes(page: Page, testInfo: TestInfo, name: string, notes: Notes): Promise<void> {
	const text = [...notes.said, '', 'workers at the end:', ...(await workersNow(page))].join('\n');
	await testInfo.attach(`${name}-messages.txt`, { body: text, contentType: 'text/plain' });
	await testInfo.attach(`${name}-screen.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

/** From the next page on, the model loads as always but never gets the words, so it never answers. */
export async function silentModel(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]): void {
			if ((message as { kind?: string } | null)?.kind === 'scan') return;
			Reflect.apply(post, this, [message, ...rest]);
		};
	});
}

/** Presses send while the model is silent and watches until the message is refused; it may not go out in any form. */
export async function sendWhileSilent(page: Page, testInfo: TestInfo, name: string, notes: Notes, start: string, secret: string[]): Promise<void> {
	const field = page.getByTestId('tl-field');
	await field.focus();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.insertText(` ${withMockMarker('', 'chat_flow_capital', 'instant').trim()}`);
	const before = notes.sent.length;
	const seen: string[] = [];
	const pressed = Date.now();
	const after = (): string => `${((Date.now() - pressed) / 1000).toFixed(1)}s`;
	await page.getByTestId('tl-send').click();
	let last = '';
	let [out, notSent] = [0, 0];
	while (Date.now() - pressed < WATCHED_MS) {
		const later = notes.sent.slice(before);
		const wentOut = later.filter((words) => words.includes(start)).length;
		const leaked = secret.filter((part) => later.some((words) => words.includes(part)));
		const refused = await page.getByTestId('tl-not-sent').count();
		const step = await page.evaluate(
			() => (window as Window & { __openmatesLastSendDebug?: { step?: string } }).__openmatesLastSendDebug?.step ?? 'none'
		);
		const now = `messages out ${wentOut}, private words out ${JSON.stringify(leaked)}, "not sent" shown ${refused}, step ${step}`;
		if (now !== last) seen.push(`${after()} ${now}`);
		last = now;
		[out, notSent] = [wentOut, refused];
		if (wentOut > 0 || refused > 0) break;
		await page.waitForTimeout(500);
	}
	seen.push(`${after()} end; frames and requests sent in all: ${notes.sent.length - before}`);
	await testInfo.attach(`${name}-send-while-silent.txt`, { body: seen.join('\n'), contentType: 'text/plain' });
	await testInfo.attach(`${name}-after-send.png`, { body: await page.screenshot(), contentType: 'image/png' });
	for (const part of secret) expect.soft(notes.sent.some((words) => words.includes(part)), 'has not left the device').toBe(false);
	expect(out, 'the message has not gone out').toBe(0);
	expect(notSent, 'the person is told').toBeGreaterThan(0);
}
