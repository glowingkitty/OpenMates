/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const { test, expect } = require('./console-monitor');
const { createSignupLogger, createStepScreenshotter } = require('./signup-flow-helpers');
const { deleteActiveChat, loginToTestAccount, sendMessage, startNewChat } = require('./helpers/chat-test-helpers');

const root = path.resolve(__dirname, '../../../..');
const privateDir = path.join(root, 'test-results/ci-private');
const composePath = path.join(privateDir, 'compose.json');
const fixture = `
import asyncio
import os
from datetime import datetime, timedelta, timezone
import httpx
from backend.core.api.app.services.provider_spend import ProviderSpendLedger, utc_timestamp

assert os.environ.get("OPENMATES_CI_ISOLATED") == "1"
assert os.environ.get("OPENMATES_CI_REAL_INFERENCE") == "1"
assert os.environ.get("CMS_URL") == "http://cms:8055"

async def run():
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        ledger = ProviderSpendLedger(client)
        await ledger.execute("create_pool", pool_id="isolated-credit-canary", grant_microusd=5_000_000,
            remaining_microusd=5_000_000, allow_paid=False,
            expires_at=utc_timestamp(datetime.now(timezone.utc) + timedelta(days=1)))
        await ledger.execute("bind_key", key_id="google_ai_studio", pool_id="isolated-credit-canary")
asyncio.run(run())
`;

function activateIsolatedCreditRouting(): void {
	if (process.env.GITHUB_ACTIONS !== 'true' || process.env.OPENMATES_CI_REAL_INFERENCE !== '1') {
		throw new Error('Provider credit fixtures require an isolated GitHub real-inference run');
	}
	const profile = JSON.parse(fs.readFileSync(composePath, 'utf8'));
	expect(profile.networks.default.internal).toBe(true);
	expect(profile.services.api.environment.OPENMATES_CI_ISOLATED).toBe('1');
	expect(profile.services.api.environment.OPENMATES_CI_REAL_INFERENCE).toBe('1');
	const run = (args: string[]) => execFileSync('docker', ['compose', '-f', composePath, ...args], {
		cwd: root, encoding: 'utf8', timeout: 120_000
	});
	run(['exec', '-T', 'api', 'python', '-c', fixture]);
	const creditEnv = {
		OPENMATES_PROVIDER_CREDIT_ROUTING: '1',
		OPENMATES_PROVIDER_SPEND_MANAGED_KEYS: 'google_ai_studio'
	};
	const overlayPath = path.join(privateDir, 'provider-credit-canary.json');
	fs.writeFileSync(overlayPath, JSON.stringify({
		services: { api: { environment: creditEnv }, 'ai-worker': { environment: creditEnv } }
	}), { mode: 0o600 });
	run(['-f', overlayPath, 'up', '-d', '--wait', '--no-deps', 'api', 'ai-worker']);
}

// contract-test: direct surface=gui.web assertions=provider-spend.routing.credits-first
test('an automatic chat uses expiring credits for a real direct Gemini reply', async ({ page }: { page: any }, testInfo: any) => {
	test.setTimeout(300_000);
	activateIsolatedCreditRouting();
	const log = createSignupLogger('PROVIDER_CREDITS');
	const capture = createStepScreenshotter(log);
	await loginToTestAccount(page, log, capture);
	await startNewChat(page, log);
	await sendMessage(page, 'What is 17 plus 25? Reply with only the number.', log);
	const assistant = page.getByTestId('message-assistant').last();
	await expect(assistant.getByTestId('generated-by')).toContainText(/Gemini 3\.5 Flash[- ]Lite/i, { timeout: 180_000 });
	await expect(assistant).toContainText('42');
	await expect(assistant).toHaveAttribute('data-streaming', 'false', { timeout: 60_000 });
	await testInfo.attach('credit-routed-gemini-reply', { body: await page.screenshot(), contentType: 'image/png' });

	const snapshot = execFileSync('docker', ['compose', '-f', composePath, 'exec', '-T', 'api',
		'python', '-m', 'backend.scripts.provider_spend', 'list'], { cwd: root, encoding: 'utf8', timeout: 30_000 });
	const ledger = JSON.parse(snapshot);
	expect(ledger.pools).toEqual([expect.objectContaining({
		id: 'isolated-credit-canary', tracked_commitment_microusd: expect.any(Number)
	})]);
	expect(ledger.pools[0].tracked_commitment_microusd).toBeGreaterThan(0);
	expect(ledger.pools[0].tracked_commitment_microusd).toBeLessThan(100_000);
	await deleteActiveChat(page, log, capture, 'provider-credit-canary');
});
