/* eslint-disable @typescript-eslint/no-require-imports -- the shared Playwright helpers are CommonJS modules */
export {};
// proof-video: not_required reason=visual_smoke_not_needed (the Playwright video and step screenshots cover each checkpoint)

/**
 * "Create a visual design" focus mode (real inference): a person asks for a print flyer or a
 * short slide deck for an event and names nothing but the event. The focus mode looks up the
 * event's style guidelines itself, asks only what is missing, and returns a print-ready Design
 * (flyer: PDF with bleed downloaded) or a Slides deck (every slide shown in fullscreen).
 * Replies are scripted short answers sent in a bounded loop until the result card appears.
 *
 * Runs manually against dev through scripts/design_print_focus_web_real_test.py (dev test
 * account, leases, installed Chromium, video on, output outside the repository). The PDF is
 * kept in the test output folder. Each test deletes its own chat, also on failure.
 *
 * ENV VARS: OPENMATES_TEST_ACCOUNT_* (email, password, OTP key), PLAYWRIGHT_TEST_BASE_URL
 */

const fs = require('fs');
const path = require('path');
const { test, expect, attachConsoleListeners, attachNetworkListeners, allowConsoleErrorPatterns } = require('./console-monitor');
const { createSignupLogger, createStepScreenshotter, getTestAccount } = require('./signup-flow-helpers');
const { loginToTestAccount, startNewChat, sendMessage, deleteActiveChat } = require('./helpers/chat-test-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { openFullscreen, closeFullscreen } = require('./helpers/embed-test-helpers');

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const ANSWER_TIMEOUT = 600_000;
const MAX_TURNS = 4;
const SETTLED_FOR_MS = 8000;
const BUSY_STATUSES = ['sending', 'queued', 'processing', 'streaming', 'waiting_for_internet', 'waiting_for_upload'];
const DESIGN_CARD = '[data-testid="embed-preview"][data-app-id="design"][data-skill-id="document"]';
const DECK_CARD = '[data-testid="embed-preview"][data-app-id="slides"][data-status="finished"]';
const FOCUS = '@focus:design:create_visual_design';

const FLYER_REPLIES = [
	'A5 portrait, printed at a copy shop. Use the official 40C3 style you found. Day and room are not fixed yet, so write "Day and room: see the 40C3 Fahrplan". Please create it now.',
	'Yes, please create the flyer now.',
	'Yes, go ahead.'
];
const DECK_REPLIES = [
	'16:9, I present from my laptop. Use the official 40C3 style you found. Please create the slides now.',
	'Yes, please create the slides now.',
	'Yes, go ahead.'
];

const CASES = [
	{
		name: 'selfhost-flyer',
		kind: 'flyer',
		brief: `${FOCUS} Make a printable flyer for my 40C3 workshop "Your own private AI assistant: self-host an open alternative to ChatGPT and Claude". 60 minutes, hands-on, bring a laptop. Preparation before the workshop: install the OpenMates CLI and run the server install with your own OpenRouter API key. Add a QR code to https://openmates.org/selfhost`,
		replies: FLYER_REPLIES
	},
	{
		name: 'coding-flyer',
		kind: 'flyer',
		brief: `${FOCUS} Make a printable flyer for my 40C3 workshop "Coding with AI agents, open source and private". 60 minutes, hands-on, bring a laptop. We build a small project with open source coding agents and keep the code on your own machine. Add a QR code to https://openmates.org`,
		replies: FLYER_REPLIES
	},
	{
		name: 'selfhost-deck',
		kind: 'deck',
		brief: `${FOCUS} Make 8 slides for the intro and demo of my 40C3 workshop "Your own private AI assistant: self-host an open alternative to ChatGPT and Claude" (60 minutes, hands-on). Cover: who I am, why self-host, what OpenMates is, what we install today (OpenMates CLI, server install with an OpenRouter key), the live demo steps, privacy on your own server, help and next steps with the link https://openmates.org/selfhost`,
		replies: DECK_REPLIES
	}
];

const userCount = (page: any): Promise<number> => page.getByTestId('message-user').count();

function readChatState(page: any, usersBefore: number) {
	return page.evaluate(({ usersBefore, busyStatuses }: { usersBefore: number; busyStatuses: string[] }) => {
		const rows = [...document.querySelectorAll<HTMLElement>(
			'[data-testid="message-user"], [data-testid="message-assistant"], [data-testid="pending-assistant-response"]'
		)];
		const roles = rows.map((row) => row.dataset.testid);
		const users = roles.filter((role) => role === 'message-user').length;
		const lastRow = rows[rows.length - 1];
		const busy = rows.some((row) => busyStatuses.includes(row.dataset.status ?? ''))
			|| Boolean(document.querySelector('[data-testid="typing-indicator"]'));
		const replied = lastRow?.dataset.testid === 'message-assistant' && rows.length - 1 > roles.lastIndexOf('message-user')
			&& Boolean(lastRow.querySelector('[data-testid="generated-by"]'));
		return { sent: users > usersBefore, replied, busy };
	}, { usersBefore, busyStatuses: BUSY_STATUSES });
}

/** Wait until the reply to our message is finished and stays finished (focus continuations follow a moment later). */
async function waitForReply(page: any, log: any, usersBefore: number) {
	let settledSince = 0;
	await expect.poll(async () => {
		const state = await readChatState(page, usersBefore);
		if (!state.sent || !state.replied || state.busy) {
			settledSince = 0;
			return false;
		}
		settledSince ||= Date.now();
		return Date.now() - settledSince >= SETTLED_FOR_MS;
	}, { timeout: ANSWER_TIMEOUT, intervals: [2000] }).toBe(true);
	log(`reply generated by: ${(await page.getByTestId('message-assistant').last().getByTestId('generated-by').textContent())?.trim()}`);
}

async function send(page: any, text: string, log: any, screenshot: any, label: string): Promise<number> {
	const before = await userCount(page);
	await sendMessage(page, text, log, screenshot, label);
	return before;
}

/** Send the brief, then scripted answers until the result card is in the chat. */
async function runUntilResult(page: any, log: any, screenshot: any, entry: (typeof CASES)[number], card: () => any) {
	await waitForReply(page, log, await send(page, entry.brief, log, screenshot, `${entry.name}-brief`));
	for (let turn = 0; turn < MAX_TURNS; turn++) {
		if ((await card().count()) > 0) return;
		if (turn >= entry.replies.length) break;
		await screenshot(page, `${entry.name}-question-${turn + 1}`);
		await waitForReply(page, log, await send(page, entry.replies[turn], log, screenshot, `${entry.name}-answer-${turn + 1}`));
	}
	if ((await card().count()) > 0) return;
	await screenshot(page, `${entry.name}-no-result`);
	throw new Error(`${entry.name}: no result card after ${MAX_TURNS} scripted turns`);
}

async function checkFlyer(page: any, log: any, screenshot: any, name: string, testInfo: any) {
	const card = page.locator(DESIGN_CARD).last();
	await expect(card.getByTestId('design-embed-thumbnail')).toBeVisible({ timeout: 180_000 });
	// Before printing, a person shows the chat's hidden details so the PDF carries the real names, not privacy labels.
	const piiToggle = page.getByTestId('chat-pii-toggle');
	if ((await piiToggle.count()) > 0 && (await piiToggle.getAttribute('data-pii-revealed')) === 'false') {
		await piiToggle.click();
		await expect(piiToggle).toHaveAttribute('data-pii-revealed', 'true');
		log('privacy details revealed for printing');
	}
	await card.scrollIntoViewIfNeeded();
	await screenshot(page, `${name}-card`, { fullPage: false });
	await card.getByTestId('result-preview-expand').click();
	await expect(page.getByTestId('design-canvas')).toBeVisible({ timeout: 30_000 });
	await page.getByTestId('design-fit').click();
	await expect(page.getByTestId('design-canvas')).toBeVisible();
	await screenshot(page, `${name}-fullscreen`, { fullPage: false });
	await page.getByTestId('design-export-toggle').click();
	const downloadPromise = page.waitForEvent('download', { timeout: 120_000 });
	await page.getByTestId('design-export-pdf').click();
	const download = await downloadPromise;
	const target = path.join(testInfo.outputDir, `${name}.pdf`);
	await download.saveAs(target);
	const bytes = fs.statSync(target).size;
	expect(bytes, 'PDF is not empty').toBeGreaterThan(5_000);
	expect(fs.readFileSync(target).subarray(0, 5).toString()).toBe('%PDF-');
	await expect(page.getByTestId('design-export-error')).toHaveCount(0);
	log(`flyer pdf: ${target} (${bytes} bytes)`);
}

async function checkDeck(page: any, log: any, screenshot: any, name: string) {
	const card = page.locator(DECK_CARD).last();
	await card.scrollIntoViewIfNeeded();
	await screenshot(page, `${name}-card`, { fullPage: false });
	const overlay = await openFullscreen(page, card);
	await expect(overlay.getByTestId('slides-deck-fullscreen')).toBeVisible({ timeout: 30_000 });
	const position = (await overlay.getByTestId('slide-position').textContent()) ?? '';
	const total = Number(position.split('/')[1]?.trim());
	log(`deck slides: ${total}`);
	expect(total).toBeGreaterThanOrEqual(6);
	expect(total).toBeLessThanOrEqual(11);
	for (let index = 1; index <= total; index++) {
		await expect(overlay.getByTestId('slide-position')).toHaveText(`${index} / ${total}`);
		await screenshot(page, `${name}-slide-${index}`, { fullPage: false });
		if (index < total) await overlay.getByTestId('slide-next').click();
	}
	await closeFullscreen(page, overlay);
}

for (const entry of CASES) {
	// contract-test: direct surface=gui.web assertions=design-editor.assistant.print
	test(`visual design focus: ${entry.name} for a 40C3 workshop (real inference)`, async ({ page }: { page: any }, testInfo: any) => {
		test.setTimeout(1_800_000);
		requireRealInference('design-print-focus', BASE_URL);
		if (!getTestAccount(1).email) throw new Error('Real-inference run requires a provisioned test account.');
		const log = createSignupLogger(entry.name);
		const screenshot = createStepScreenshotter(log, { filenamePrefix: entry.name });
		attachConsoleListeners(page);
		attachNetworkListeners(page);
		// Known startup race shared with the slides specs, and a stuck recovery record of an older chat on
		// the shared dev account (TASK-4642); neither touches the chat this test creates.
		allowConsoleErrorPatterns([/WebSocket changed before message dispatch/, /Connection failed, cannot send message: \{type: get_chat_model_preference/,
			/Output recovery failed: .*Canonical diff content differs from sealed recovery output/]);
		await page.setViewportSize({ width: 1440, height: 1000 });
		await loginToTestAccount(page, log, screenshot);
		await startNewChat(page, log);
		const card = () => page.locator(entry.kind === 'flyer' ? DESIGN_CARD : DECK_CARD);
		try {
			await runUntilResult(page, log, screenshot, entry, card);
			if (entry.kind === 'flyer') await checkFlyer(page, log, screenshot, entry.name, testInfo);
			else await checkDeck(page, log, screenshot, entry.name);
		} finally {
			const overlay = page.getByTestId('embed-fullscreen-overlay').last();
			if ((await overlay.count()) > 0 && (await overlay.isVisible())) await page.keyboard.press('Escape');
			if (/chat-id=/.test(page.url())) await deleteActiveChat(page, log);
		}
	});
}
