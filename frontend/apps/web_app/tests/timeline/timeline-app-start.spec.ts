/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/**
 * An app of several files, opened from its chat on the timeline: its button "Start preview" can be
 * pressed and starts the preview for exactly this app and chat, once, after the person allowed it.
 * Opening it alone starts nothing. Real signed-in account, real stack; a client stores the chats
 * beforehand. Only the sandbox itself is not started: its answers are given here.
 */
export {};
import type { Page, Route, TestInfo } from '@playwright/test';
import type { FinishedChat, StoredEmbed } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const FENCE = '`'.repeat(3);
const FILES = [
	{ path: 'package.json', language: 'json', code: '{"name":"focus-timer","scripts":{"dev":"vite"}}' },
	{ path: 'src/App.svelte', language: 'svelte', code: '<h1>Focus timer</h1>' }
];

interface StoredApp {
	chat: FinishedChat;
	appId: string;
}

function appChat(age: number): StoredApp {
	const appId = randomUUID();
	const files = FILES.map((file) => ({ ...file, id: randomUUID() }));
	const embeds: StoredEmbed[] = [
		{
			id: appId, type: 'application', appId: 'code', skillId: 'application',
			content: {
				type: 'application', app_id: 'code', skill_id: 'application', status: 'finished', name: 'Focus timer', framework: 'svelte', runtime: 'node',
				file_refs: files.map(({ path, id }) => ({ path, embed_id: id })), entrypoints: [{ kind: 'web', command: 'npm run dev', port: 5173 }]
			}
		},
		...files.map(({ id, path, language, code }) => ({
			id, type: 'code', appId: 'code', skillId: 'code',
			content: { type: 'code', app_id: 'code', skill_id: 'code', status: 'finished', language, filename: path, code, line_count: 1 }
		}))
	];
	const answer = `${FENCE}json\n${JSON.stringify({ type: 'application', embed_id: appId })}\n${FENCE}\n\nThe timer is ready.`;
	return { appId, chat: { id: randomUUID(), title: 'Focus timer', question: 'Build me a focus timer', answer, icon: 'code', category: 'software_development', at: Math.floor(Date.now() / 1000) - age, embeds } };
}

const attach = async (page: Page, testInfo: TestInfo, name: string): Promise<void> =>
	testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });

// contract-test: tooling
test('the preview of an app can be started from its opened view', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const sizes = [['phone', 390, 844], ['ipad', 820, 1180], ['laptop', 1280, 800]] as const;
	const apps = sizes.map((_, i) => appChat(600 - i * 10));

	const pressed: { appId: string; chatId: string }[] = [];
	await page.route('**/v1/applications/*/preview/start', async (route: Route) => {
		const body = route.request().postDataJSON() as { chat_id: string; auto_started: boolean };
		// The chat's own automatic start is not what is tested; without a stored decision the server refuses it.
		if (body.auto_started) return route.fulfill({ status: 403, json: { detail: { code: 'e2b_consent_required' } } });
		pressed.push({ appId: new URL(route.request().url()).pathname.split('/').at(-3) ?? '', chatId: body.chat_id });
		return route.fulfill({ json: { session_id: randomUUID(), preview_url: 'https://preview.example.org/', status: 'queued', credits_per_minute: 3 } });
	});
	await page.route('**/v1/applications/preview/*', (route: Route) =>
		route.fulfill({ json: { session_id: new URL(route.request().url()).pathname.split('/').at(-1), status: 'queued' } })
	);

	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, apps.map((app) => app.chat));
	await helper.close();

	for (const [i, [device, width, height]] of sizes.entries()) {
		await test.step(`${device}: opening starts nothing, the button starts it once`, async () => {
			const { chat, appId } = apps[i];
			await page.setViewportSize({ width, height });
			await page.goto(`/dev/timeline?day=day&card=${chat.id}&mode=chat`);
			await expect(page.getByTestId('tl-msg-assistant')).toContainText('The timer is ready.', { timeout: 90_000 });
			await page.getByTestId('tl-chat-thread').getByTestId('embed-preview').first().click();
			const open = page.getByTestId('tl-embed-full');
			const start = open.getByTestId('application-start-preview');
			await expect(start).toBeVisible({ timeout: 30_000 });
			await expect(start, 'the button is not dead').toBeEnabled();
			await expect(open.getByTestId('application-preview-files')).toContainText('src/App.svelte');
			expect(pressed, 'opening it alone starts nothing').toHaveLength(i);
			await attach(page, testInfo, `app-open-${device}`);
			await start.click();
			if (i === 0) {
				await expect(page.getByTestId('e2b-consent-dialog')).toBeVisible({ timeout: 15_000 });
				expect(pressed, 'nothing starts before the person allowed it').toHaveLength(0);
				await attach(page, testInfo, `app-consent-${device}`);
				await page.getByTestId('e2b-consent-allow').click();
			}
			await expect.poll(() => pressed.length, { timeout: 30_000 }).toBe(i + 1);
			expect(pressed[i]).toEqual({ appId, chatId: chat.id });
			await expect(start, 'it is being started').toHaveCount(0);
			await attach(page, testInfo, `app-starting-${device}`);
		});
	}
});
