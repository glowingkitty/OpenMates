/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): an account with many projects does not flood the server.
 * Counts the real project and file reads of the page: opening the timeline and the Projects page,
 * a change of one project, and a server that refuses.
 */
export {};
import type { Page, Request } from '@playwright/test';
import type { SeedMore } from './helpers/seed-projects-tasks-workflows';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { openTimeline } = require('./helpers/shoot-state');
const { PROJECT_NAME, createMoreProjects, seedProjectsAndTasks } = require('./helpers/seed-projects-tasks-workflows');

const { email, password, otpKey } = getTestAccount();
/** The queue starts four reads a second; one more may fall into a counted second by timer jitter. */
const PEAK = 5;

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-projects-calm.spec.ts'));

/** Reads of project contents and project files, with their start times. */
class Reads {
	private all: { at: number; items: boolean }[] = [];
	constructor(page: Page) {
		page.on('request', (request: Request) => {
			const path = new URL(request.url()).pathname;
			const items = /\/v1\/projects\/[^/]+\/items$/.test(path);
			if (request.method() === 'GET' && (items || /\/v1\/embeds\/[^/]+\/encrypted$/.test(path))) this.all.push({ at: Date.now(), items });
		});
	}
	/** Waits until nothing was read for three seconds (at most a minute), or for `forMs`; reports and starts anew. */
	async take(page: Page, name: string, forMs?: number): Promise<{ items: number; files: number; peak: number }> {
		const end = Date.now() + 60_000;
		await page.waitForTimeout(forMs ?? 5_000); // playwright-determinism: allow - the time itself is measured: requests are counted while it passes
		while (!forMs && Date.now() < end && Date.now() - (this.all.at(-1)?.at ?? 0) < 3_000) await page.waitForTimeout(500); // playwright-determinism: allow - the time itself is measured: requests are counted while it passes
		const times = this.all.map((r) => r.at);
		const items = this.all.filter((r) => r.items).length;
		const peak = Math.max(0, ...times.map((t) => times.filter((u) => u >= t && u < t + 1000).length));
		const counted = { items, files: this.all.length - items, peak };
		console.log(`[reads] ${name}: ${JSON.stringify(counted)}`);
		this.all = [];
		return counted;
	}
}

// contract-test: tooling
test('timeline: many projects are read calmly', async ({ page }: { page: Page }) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	let projects = 2;
	const { projectId } = await seedProjectsAndTasks(page, async (...[cli, apiUrl, home, chatId]: Parameters<SeedMore>) => {
		projects += await createMoreProjects(cli, apiUrl, home, chatId);
	});

	const reads = new Reads(page);
	const tile = (on: Page) => on.locator(`[data-testid="tl-project-tile"][data-project-id="${projectId}"]`);
	await page.setViewportSize({ width: 390, height: 844 });
	await openTimeline(page, 'view=projects&theme=light', 'tl-projects');
	await expect(tile(page)).toContainText(PROJECT_NAME, { timeout: 60_000 });
	const opened = await reads.take(page, 'open projects');
	expect.soft(opened.items, 'the reads were seen').toBeGreaterThan(0);
	expect.soft(opened.items, 'at most the chats and the contents of each project').toBeLessThanOrEqual(2 * projects);
	expect.soft(opened.peak, 'most reads within a second').toBeLessThanOrEqual(PEAK);

	// Longer than the 30 s after which the old index was read again as a whole.
	await page.waitForTimeout(32_000); // playwright-determinism: allow - the time itself is measured: requests are counted while it passes
	await reads.take(page, 'idle');
	const change = (id?: string) =>
		page.evaluate((p) => void window.dispatchEvent(new CustomEvent('openmates-projects-changed', { detail: { projectId: p } })), id);
	await change(projectId);
	const changed = await reads.take(page, 'one project changed');
	expect.soft(changed.items, 'only the changed project is read again').toBeLessThanOrEqual(2);

	// ── A server that refuses is asked once per project, not again and again ──
	await page.route('**/v1/projects/*/items*', (route) => route.fulfill({ status: 503, body: '{}' }));
	await openTimeline(page, 'view=projects&theme=light', 'tl-projects');
	const refused = await reads.take(page, 'server refuses, 30 seconds', 30_000);
	expect.soft(refused.items, 'no endless retry').toBeLessThanOrEqual(2 * projects);
	expect.soft(refused.peak, 'most reads within a second').toBeLessThanOrEqual(PEAK);
	await page.unroute('**/v1/projects/*/items*');
});
