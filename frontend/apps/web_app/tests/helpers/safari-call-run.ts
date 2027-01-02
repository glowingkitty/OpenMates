/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * One call on the timeline of a phone, judged by what was heard and seen: the answer is heard to its
 * end, a picture stands on the chat's card, and both belong to this answer (same chat).
 */
import type { Page } from '@playwright/test';
import { ask, condition, heard, micReady, type Heard } from './safari-call';

const { expect } = require('./cookie-audit');
const { acknowledgeVoice, openTimeline } = require('../timeline/helpers/call-conversation');

export interface CallResult {
	label: string;
	heardSeconds: number;
	longestGapSeconds: number;
	firstSoundSeconds: number | null;
	/** Letters of the answer as the call showed it. */
	spokenLetters: number;
	pictureThere: boolean;
	pictureChatId: string | null;
	/** What the chat's card says: title and summary. */
	cardText: string;
	detectorReady: number;
	detectorFailed: number;
	good: boolean;
	why: string[];
}

/**
 * `lettersPerSecond`: no voice of ours speaks faster, so less sound than this means that words were missing.
 * `endSeconds`: silence after which the answer is over (longer than a look-up inside an answer may take).
 */
export const LIMITS = { longestGapSeconds: 2.5, minHeardSeconds: 1.5, lettersPerSecond: 24, endSeconds: 9 };

const callLog = new WeakMap<Page, string[]>();

/** Signed in, voice notice accepted, timeline open on `/dev/timeline` (the page the call opens from). */
export async function openCallPage(page: Page): Promise<void> {
	if (!callLog.has(page)) {
		const lines: string[] = [];
		callLog.set(page, lines);
		// Fixed words of the call engine only, never a chat's content.
		page.on('console', (message) => {
			if (/^\[(VoiceCall|timeline\/call)\]/.test(message.text())) lines.push(message.text().slice(0, 200));
		});
	}
	await acknowledgeVoice(page);
	await openTimeline(page, 'light');
}

/** Ids of the chats that have a card on the timeline. */
async function chatCards(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		[...document.querySelectorAll('[data-card-id]')].map((card) => card.getAttribute('data-card-id') ?? '').filter((id) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id))
	);
}

export async function oneCall(page: Page, label: string, clip: string, slice?: { from: number; seconds: number }): Promise<CallResult> {
	const bar = page.getByTestId('tl-call-bar');
	const before = new Set(await chatCards(page));
	await page.getByTestId('tl-mic').tap();
	await expect.poll(() => bar.getAttribute('data-status'), { timeout: 45_000, intervals: [100] }).toMatch(/live|error/);
	if ((await bar.getAttribute('data-status')) !== 'live') {
		const said = (await bar.innerText()).trim().replace(/\s+/g, ' ');
		throw new Error(`the call did not start: "${said}" ${await condition(page)} ${(callLog.get(page) ?? []).slice(-6).join(' | ')}`.slice(0, 900));
	}
	await expect.poll(() => micReady(page), { message: 'the call asked for the microphone' }).toBe(true);
	await expect(page.getByTestId('tl-call-line')).toContainText('Listening', { timeout: 20_000 });
	await ask(page, clip, slice);

	await expect(bar, 'the answer starts').toHaveAttribute('data-speaker', 'assistant', { timeout: 90_000 });
	// The bar names who spoke last, also after the voice has ended: only the loudspeaker tells the end.
	const quiet = ({ lastSoundAfterQuestionSeconds: last, nowAfterQuestionSeconds: now }: Heard) => now - (last ?? 0) > (last === null ? 45 : LIMITS.endSeconds);
	await expect.poll(async () => quiet(await heard(page)), { timeout: 150_000, intervals: [500] }).toBe(true);
	const spokenLetters = (await page.getByTestId('tl-call-said').last().innerText()).trim().length;
	await page.getByTestId('tl-call-end').tap();
	await expect(bar).toHaveCount(0, { timeout: 15_000 });
	const final = await heard(page);

	// The call's own card is the one that was not there before the call.
	let pictureChatId: string | null = null;
	await expect
		.poll(async () => (pictureChatId = (await chatCards(page)).find((id) => !before.has(id)) ?? null), { message: 'the call left a chat card', timeout: 60_000 })
		.not.toBeNull();
	const card = page.locator(`[data-card-id="${pictureChatId}"]`).first();
	const picture = card.getByTestId('tl-chat-picture');
	const pictureThere = await picture
		.first()
		.waitFor({ state: 'visible', timeout: 60_000 })
		.then(() => true, () => false);
	const cardText = (await card.innerText()).trim();

	const heardSeconds = final.heardSeconds;
	const why: string[] = [];
	if (heardSeconds < LIMITS.minHeardSeconds) why.push(`only ${heardSeconds}s heard`);
	if (final.longestGapSeconds > LIMITS.longestGapSeconds) why.push(`a ${final.longestGapSeconds}s silence inside the answer`);
	if (heardSeconds < spokenLetters / LIMITS.lettersPerSecond) why.push(`only ${heardSeconds}s heard of ${spokenLetters} letters`);
	if (!pictureThere) why.push('no picture on the chat card');
	if (final.detectorFailed > 0) why.push('the speech detector failed');
	return {
		label,
		heardSeconds,
		longestGapSeconds: final.longestGapSeconds,
		firstSoundSeconds: final.firstSoundAfterQuestionSeconds,
		spokenLetters,
		pictureThere,
		pictureChatId,
		cardText,
		detectorReady: final.detectorReady,
		detectorFailed: final.detectorFailed,
		good: why.length === 0,
		why
	};
}
