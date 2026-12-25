/**
 * What a spoken sentence with personal data leaves the device as, on the timeline and in the
 * current app: the timeline must protect it exactly as the current app does, not less, and ask
 * no more. The recorded voice says something harmless, so the test replaces the words that come
 * back from speech recognition and reads the turn the page then sends to the AI.
 *
 * The file name matters: CI gives the recorded voice only to voice-call*.spec.ts.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import type { Page, TestInfo, WebSocketRoute } from '@playwright/test';
import { installNativeVoiceInput, nativeVoiceInput } from './helpers/voice-call-test-helpers';
import { acknowledgeVoice, openTimeline } from './timeline/helpers/call-conversation';

const test = withProofAudio(auditedTest);
test.use({
	launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) },
	permissions: ['microphone'],
	actionTimeout: 15_000
});
test.describe.configure({ retries: 0 });

const EMAIL = 'albert.einstein@example.org';
const PERSON = 'Albert Einstein';
const SENTENCE = `${PERSON} likes ramen, write to ${EMAIL} about it`;

/** Every sentence recognised in the call becomes SENTENCE before the page sees it. */
async function sayInstead(page: Page): Promise<void> {
	await page.routeWebSocket('**/v1/voice-call*', (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		server.onMessage((data) => {
			if (typeof data === 'string') {
				const message = JSON.parse(data);
				if (message.type === 'transcript' && typeof message.text === 'string' && message.text.trim()) {
					socket.send(JSON.stringify({ ...message, text: SENTENCE }));
					return;
				}
			}
			socket.send(data);
		});
	});
}

/** The words of every turn that the page sends to the AI in readable form. */
function sentToTheAi(page: Page): string[] {
	const words: string[] = [];
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname !== '/v1/ws') return;
		socket.on('framesent', ({ payload }) => {
			if (typeof payload !== 'string') return;
			const frame = JSON.parse(payload);
			if (frame.type !== 'chat_turn_admit') return;
			const content = frame.payload?.inference_request?.message?.content;
			if (typeof content === 'string') words.push(content);
		});
	});
	return words;
}

async function speak(page: Page): Promise<void> {
	await expect.poll(async () => (await nativeVoiceInput(page)).speechReady).toBe(true);
	await page.evaluate(() =>
		(window as unknown as { __nativeVoiceInput: { play: (short: boolean) => void } }).__nativeVoiceInput.play(false)
	);
}

/** The rule for both apps: the address is replaced, the name is not, and nobody is asked. */
async function sameProtection(page: Page, testInfo: TestInfo, words: string[], app: string): Promise<void> {
	await expect.poll(() => words.length, { message: 'the spoken turn was sent', timeout: 90_000 }).toBeGreaterThan(0);
	await testInfo.attach(`sent-${app}`, { body: words.join('\n'), contentType: 'text/plain' });
	await testInfo.attach(`screen-${app}`, { body: await page.screenshot(), contentType: 'image/png' });
	for (const said of words) {
		expect(said, 'the email address stays on the device').not.toContain(EMAIL);
		expect(said, 'a name is not recognised in a call').toContain(PERSON);
		expect(said).toContain('ramen');
	}
}

// contract-test: tooling
test('a spoken email address does not reach the AI from the timeline', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(240_000);
	const words = sentToTheAi(page);
	await sayInstead(page);
	await installNativeVoiceInput(page);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await acknowledgeVoice(page);
	await openTimeline(page, 'light');
	await page.getByTestId('tl-mic').click();
	await expect(page.getByTestId('tl-call-bar')).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
	await speak(page);
	await sameProtection(page, testInfo, words, 'timeline');
	await page.getByTestId('tl-call-end').click();
});

// contract-test: tooling
test('a spoken email address does not reach the AI from the current app', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(240_000);
	const words = sentToTheAi(page);
	await sayInstead(page);
	await installNativeVoiceInput(page);
	await loginToTestAccount(page, () => {}, async () => {});
	await acknowledgeVoice(page);
	await page.locator('[data-testid="voice-call-start"]:visible').click();
	await expect(page.getByTestId('voice-call-status-text')).toHaveText('Listening · You can speak now', { timeout: 45_000 });
	await speak(page);
	await sameProtection(page, testInfo, words, 'current-app');
	await page.getByTestId('voice-call-hangup').click();
});
