/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading a stored chat and typed messages, no sound is played or recorded
/**
 * A chat in which a name and an address were hidden from the AI. On this screen the answer, the
 * e-mail made in it and the picture above it show the real words. None of them leaves the device
 * because of that, and a word the person chooses to share still goes out as written.
 * The chat is stored by a client with its own keys; the answers to the typed messages are prepared.
 */
export {};
import type { Page, Request, TestInfo, WebSocket } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const SIZES = [['phone', { width: 390, height: 844 }], ['ipad', { width: 820, height: 1180 }], ['laptop', { width: 1280, height: 800 }]] as const;
const [NAME, MAIL] = ['Jana Wolff', 'jana.wolff@example.org'];
// The app hides a name word by word.
const [FIRST_CODE, LAST_CODE, MAIL_CODE] = ['[PERSON_NAME_1_77ca0b1d]', '[PERSON_NAME_2_77ca0b1d]', '[EMAIL_1_org]'];
const NAME_CODE = `${FIRST_CODE} ${LAST_CODE}`;
const REAL = ['Jana', 'Wolff', MAIL];
const CHECKED_MS = 90_000;

/** Two e-mails in one answer: the last one is its picture, the first one stays among the words. */
const DRAFT_ID = randomUUID();
const RESULT_ID = randomUUID();
const CHAT: FinishedChat = {
	id: randomUUID(),
	title: 'Mail about the garden',
	question: `Please write to ${NAME_CODE}, ${MAIL_CODE}, about the garden.`,
	hidden: [{ placeholder: FIRST_CODE, original: 'Jana', type: 'PERSON_NAME' }, { placeholder: LAST_CODE, original: 'Wolff', type: 'PERSON_NAME' }, { placeholder: MAIL_CODE, original: MAIL, type: 'EMAIL' }],
	icon: 'mail',
	category: 'general_knowledge',
	answer: `${[DRAFT_ID, RESULT_ID].map((id) => `\`\`\`json\n${JSON.stringify({ type: 'mail-email', embed_id: id })}\n\`\`\``).join('\n\n')}\n\nThe mail to ${NAME_CODE} is ready.`,
	at: Math.floor(Date.now() / 1000) - 900,
	embeds: [{
		id: DRAFT_ID, type: 'mail-email', appId: 'mail', skillId: 'email',
		content: { receiver: MAIL_CODE, subject: 'A short hello', content: `Hi ${NAME_CODE},\nhow is the garden?`, footer: '', status: 'finished' }
	}, {
		id: RESULT_ID, type: 'mail-email', appId: 'mail', skillId: 'email',
		content: { receiver: MAIL_CODE, subject: 'The garden', content: `Hi ${NAME_CODE},\nthe herbs on the balcony are doing well.`, footer: '', status: 'finished' }
	}]
};

interface Sent {
	/** Which message or address it was, without any of its content. */
	kind: string;
	words: string;
}

function frameKind(words: string): string {
	try {
		return `socket ${String(JSON.parse(words).type)}`;
	} catch {
		return 'socket, not JSON';
	}
}

function requestKind(request: Request): string {
	const { protocol, host, pathname } = new URL(request.url());
	return `${request.method()} ${request.resourceType()} ${/^https?:$/.test(protocol) ? `${host}${pathname}` : protocol}`;
}

/** Everything the page sends in the clear, over the socket and as requests. What stays in the page (`data:`, `blob:`) is not sent. */
function recordSent(page: Page): Sent[] {
	const sent: Sent[] = [];
	page.on('websocket', (socket: WebSocket) =>
		socket.on('framesent', ({ payload }: { payload: string | Buffer }) => {
			const words = payload.toString();
			sent.push({ kind: frameKind(words), words });
		})
	);
	page.on('request', (request: Request) => {
		if (/^(data|blob):/.test(request.url())) return;
		sent.push({ kind: requestKind(request), words: `${request.url().replaceAll('%40', '@')} ${request.postData() ?? ''}` });
	});
	return sent;
}
/** Which lines of the browser's log held it: where each begins, up to the words in question. */
function logLines(words: string, part: string): string {
	const strings: string[] = [];
	JSON.parse(words.slice(words.indexOf('{')), (_key, value: unknown) => {
		if (typeof value === 'string' && value.includes(part)) strings.push(value.slice(0, Math.min(90, value.indexOf(part))));
		return value;
	});
	return [...new Set(strings)].join(' | ');
}
/** Names only the kinds: a failed check must not print what was sent. */
const holding = (sent: Sent[], part: string): string[] =>
	sent.filter(({ words }) => words.includes(part)).map(({ kind, words }) => (kind.endsWith('client-logs') ? `${kind}: ${logLines(words, part)}` : kind));

async function send(page: Page, words: string): Promise<void> {
	await page.getByTestId('tl-send').click();
	await expect(page.getByTestId('tl-msg-user').last()).toContainText(words, { timeout: CHECKED_MS });
	await expect(page.getByTestId('tl-msg-assistant').last()).toHaveAttribute('data-streaming', 'false', { timeout: CHECKED_MS });
	await expect(page.getByTestId('tl-not-sent')).toHaveCount(0);
	// It closes once the words have gone out; the next ones are not typed into a field that is just leaving.
	await expect(page.getByTestId('tl-field'), 'the field has closed').toHaveCount(0);
}

async function write(page: Page, words: string): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(withMockMarker(words, 'chat_flow_capital', 'instant'));
	await expect(field).toContainText(words);
}

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('timeline: what was hidden from the AI is shown as written, and still does not leave the device', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(SIZES[0][1]);
	const sent = recordSent(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-hidden-names');
	const helper = await page.context().newPage();
	await storeFinishedChats(helper, [CHAT]);
	await helper.close();
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	await test.step('the answer, its e-mail and the picture show the real words', async () => {
		// A tap on the card shows its picture first; the words are in its chat.
		await page.goto(`/dev/timeline?day=day&card=${CHAT.id}&mode=chat`);
		const answer = page.getByTestId('tl-msg-assistant');
		await expect(answer).toContainText(`The mail to ${NAME} is ready.`, { timeout: 90_000 });
		const said = answer.getByText('Jana', { exact: true }).first();
		const looks = await said.evaluate((el: Element) => [el, el.parentElement ?? el].map((one) => `${getComputedStyle(one).color} ${getComputedStyle(one).fontWeight}`));
		expect(looks[0], 'the name in the answer looks like the words around it').toBe(looks[1]);
		const result = answer.getByTestId('embed-preview').filter({ hasText: 'A short hello' });
		await expect(result).toContainText(MAIL, { timeout: 30_000 });
		await expect(result).toContainText(`Hi ${NAME},`);
		const word = result.getByText('Jana', { exact: true });
		await expect(word, 'the name only tells, it is no button').toHaveRole('mark');
		const [own, around] = await word.evaluate((el: Element) => [el, el.parentElement ?? el].map((one) => getComputedStyle(one).color));
		expect(own, 'it looks like the words around it').toBe(around);
		const above = page.getByTestId('tl-chat-picture');
		await expect(above).toHaveAttribute('data-made', 'drawn', { timeout: 30_000 });
		await expect(above).toContainText(MAIL);
		await expect(above).toContainText(NAME);
		await expect(above, 'the last e-mail is the picture').toContainText('The garden');
		await expect(answer.getByTestId('embed-preview'), 'and does not stand below it again').toHaveCount(1);
		await expect(page.getByTestId('tl-chat-thread'), 'no code is left to see').not.toContainText(/PERSON_NAME|EMAIL_1/);
		for (const [device, size] of SIZES) {
			await page.setViewportSize(size);
			await settled(page);
			await testInfo.attach(`hidden-names-${device}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		}
		await page.setViewportSize(SIZES[0][1]);
		const place = await word.boundingBox();
		if (!place) throw new Error('the name in the e-mail has no place on the screen');
		await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
		await expect(page.getByTestId('tl-embed-full'), 'a press on the name opens the e-mail').toBeVisible({ timeout: 30_000 });
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('tl-embed-full')).toHaveCount(0);
		for (const part of REAL) expect(holding(sent, part), 'showing them sends nothing of them').toEqual([]);
	});

	await test.step('a new question with the same name goes out without it', async () => {
		await write(page, `And what does ${NAME} grow?`);
		await send(page, `And what does ${NAME} grow?`);
		await expect.poll(() => holding(sent, 'And what does').length, { timeout: 60_000 }).toBeGreaterThan(0);
		for (const part of REAL) expect(holding(sent, part), 'has not left the device').toEqual([]);
	});

	await test.step('a name the person shares this time goes out as written, the address stays hidden', async () => {
		await write(page, `Please greet ${NAME} at ${MAIL}.`);
		const mark = page.locator('[data-testid="tl-private-mark"][data-kind="name"]').first();
		await expect(mark).toBeVisible({ timeout: CHECKED_MS });
		const box = await mark.boundingBox();
		if (!box) throw new Error('the marked name has no place on the screen');
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await page.getByTestId('tl-private-share').click();
		await expect(mark).toHaveCount(0);
		await send(page, `Please greet ${NAME} at ${MAIL}.`);
		await expect.poll(() => holding(sent, `Please greet ${NAME}`).length, { timeout: 60_000 }).toBeGreaterThan(0);
		expect(holding(sent, MAIL), 'the address has not left the device').toEqual([]);
		await settled(page);
		await testInfo.attach('hidden-names-shared.png', { body: await page.screenshot(), contentType: 'image/png' });
	});
});
