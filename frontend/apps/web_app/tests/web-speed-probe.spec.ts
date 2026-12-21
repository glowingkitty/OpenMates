/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test helpers. */
// contract-test-file: tooling
// proof-audio: not_required reason=text chat timing only, no audio is played or recorded
/**
 * Signed-in web speed probe for a deployed app (dev or production): how long a
 * reply takes to start and how long opening an existing chat takes, as the
 * user sees it. Owner-approved runs only (TASK-9482); it never runs in the
 * default suite. Credentials come from the environment and never enter the
 * report; the report holds timings, model names and counts only.
 *
 * Reply start per sample (new chat each): click Send -> first outbound frame ->
 * ai_typing_started -> first ai_message_update frame (first token reached the
 * browser) -> first visible answer word -> final chunk.
 * Chat open per sample (cached launch, then click an existing chat in the
 * sidebar): click -> first readable message -> history settled (message count,
 * embed previews and height unchanged for one second; later changes count as
 * pop-in).
 */
import { runWebSpeedProbe } from './helpers/web-speed-probe';

const { test } = require('@playwright/test');
const crypto = require('node:crypto');

const ORIGIN = process.env.WEB_SPEED_ORIGIN || '';
const SENDS = Number(process.env.WEB_SPEED_SENDS || '6');
const OPENS = Number(process.env.WEB_SPEED_OPENS || '8');
const OUT = process.env.WEB_SPEED_OUTPUT || 'test-results/web-speed-probe.json';
// Typed mode: type each prompt key by key and pause before Send, like a person,
// so the typing-time privacy scan can finish. Default: paste and click at once.
const TYPE_DELAY_MS = Number(process.env.WEB_SPEED_TYPE_DELAY_MS || '0');
const PAUSE_BEFORE_SEND_MS = Number(process.env.WEB_SPEED_PAUSE_BEFORE_SEND_MS || '0');
// Optional main model per message, picked with the composer's @-mention (e.g. claude-haiku-5-5 /
// "Claude Haiku 5.5"); no account setting changes. Empty: the automatic model choice.
const MODEL_QUERY = process.env.WEB_SPEED_MODEL_QUERY || '';
const MODEL_NAME = process.env.WEB_SPEED_MODEL_NAME || '';
test.use({ serviceWorkers: 'allow', viewport: { width: 1680, height: 1000 } });

function totp(secret: string): string {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	let bits = ''; const bytes: number[] = [];
	for (const c of secret.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
		bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
		while (bits.length >= 8) { bytes.push(parseInt(bits.slice(0, 8), 2)); bits = bits.slice(8); }
	}
	const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
	const digest = crypto.createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
	const offset = digest[19] & 15;
	return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

test('web speed probe: reply start and chat open', async ({ page }) => {
	test.skip(process.env.WEB_SPEED_PROBE !== '1', 'Owner-approved speed probe only');
	test.setTimeout(30 * 60 * 1000);
	if (!/^https:\/\/[a-z0-9.-]+$/.test(ORIGIN)) throw new Error('WEB_SPEED_ORIGIN must be an https origin');
	const email = process.env.WEB_SPEED_EMAIL || process.env.OPENMATES_TEST_ACCOUNT_EMAIL;
	const password = process.env.WEB_SPEED_PASSWORD || process.env.OPENMATES_TEST_ACCOUNT_PASSWORD;
	const otpKey = process.env.WEB_SPEED_OTP_KEY || process.env.OPENMATES_TEST_ACCOUNT_OTP_KEY;
	if (!email || !password) throw new Error('Speed probe credentials missing');

	await runWebSpeedProbe(page, {
		origin: ORIGIN, output: OUT, sends: SENDS, opens: OPENS, modelQuery: MODEL_QUERY, modelName: MODEL_NAME,
		typeDelayMs: TYPE_DELAY_MS, pauseBeforeSendMs: PAUSE_BEFORE_SEND_MS,
		login: async page => {
			await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
			await page.getByTestId('header-login-signup-btn').click();
			await page.getByTestId('tab-login').click();
			await page.getByTestId('login-email-input').fill(email);
			await page.getByTestId('login-continue-button').click();
			await page.getByTestId('login-password-input').fill(password);
			await page.getByTestId('login-submit-button').click();
			const otp = page.getByTestId('login-otp-input');
			const auth = page.locator('[data-authenticated="true"]');
			await Promise.race([otp.waitFor({ state: 'visible', timeout: 45000 }), auth.first().waitFor({ state: 'visible', timeout: 45000 })]);
			if (await otp.isVisible()) {
				if (!otpKey) throw new Error('Speed probe OTP key missing');
				await otp.fill(totp(otpKey));
				if (await page.getByTestId('login-submit-button').isVisible()) await page.getByTestId('login-submit-button').click();
			}
			await auth.first().waitFor({ state: 'visible', timeout: 45000 });
			await page.getByTestId('message-editor').waitFor({ state: 'visible', timeout: 45000 });
			await page.waitForTimeout(15000); // Let the initial sync settle so sends measure the steady state. // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
		},
	});
});
