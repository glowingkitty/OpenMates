/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens
/**
 * One row per address of deployment-notes/timeline-address-list.md that the main page reads in its
 * address (the part after "#"): signed in and signed out, opened fresh and as a change of the address
 * under an open page. A row says where it must lead; rows that are only observed (`assert: false`)
 * add their result to the attached table "where it leads now" without failing the run.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });

type Row = {
	address: string;
	/** The view the timeline shows when signed in (`data-view` of its root); a toast says the address names nothing. */
	view?: string;
	notFound?: boolean;
	/** Checked only by looking: the result goes into the table, a different one does not fail. */
	assert: boolean;
};

const NOT_FOUND = /This page does not exist/i;

const ROWS: Row[] = [
	{ address: '#projects', view: 'projects', assert: true },
	{ address: '#projects&quick-create=doc', view: 'projects', assert: true },
	{ address: '#tasks', view: 'tasks', assert: true },
	{ address: '#plans', view: 'tasks', assert: true },
	{ address: '#workflows', view: 'workflows', assert: true },
	{ address: '#running-chats', view: 'timeline', assert: true },
	{ address: '#task-id=t-example', view: 'task', assert: true },
	{ address: '#workflow-id=w-example', view: 'workflow', assert: true },
	{ address: '#workflow-id=w-example&workflow-tab=runs&run-id=r-example', view: 'workflow', assert: true },
	{ address: '#project-id=p-example', view: 'project', assert: true },
	{ address: '#settings/privacy', view: 'settings', assert: true },
	{ address: '#settings/newsletter', view: 'settings', assert: true },
	{ address: '#settings/billing/invoices', view: 'settings', assert: true },
	{ address: '#settings/account/security/recovery-key', view: 'settings', assert: true },
	{ address: '#settings/notifications/chat', view: 'settings', assert: true },
	{ address: '#settings/support', view: 'settings', assert: true },
	{ address: '#apps/all', view: 'settings', assert: true },
	{ address: '#settings/apps/design', view: 'settings', assert: true },
	{ address: '#gift-card=nonsense', notFound: true, assert: true },
	{ address: '#embed-id=abc-example', notFound: true, assert: true },
	{ address: '#404=%2Fno%2Fsuch%2Fpage', notFound: true, assert: true },
	{ address: '#settings/account/delete/acc-example', view: 'settings', assert: false },
	{ address: '#settings/newsletter/confirm/token-example', view: 'settings', assert: false },
	{ address: '#settings/email/block/someone%40example.org', view: 'settings', assert: false },
	{ address: '#settings/teams/invites/inv-example', view: 'settings', assert: false },
	{ address: '#chat-id=c-example', assert: false },
	{ address: '#chat-id=c-example&message-id=m-example', assert: false },
	{ address: '#chat-id=c-example&team-id=t-example', assert: false },
	{ address: '#message=hello', assert: false },
	{ address: '#compose', assert: false },
	{ address: '#login', assert: false }
];

type Seen = { row: Row; how: string; who: string; view: string | null; notFound: boolean; stayed: boolean; ok: boolean };

/** What the page shows once it has read the address: its root's view, the "does not exist" line, the path. */
async function look(page: Page, row: Row, how: string, who: string): Promise<Seen> {
	const state = page.getByTestId('tl-ready').or(page.getByTestId('tl-signed-out')).first();
	await expect(state, 'the page stands: no blank page, no loop').toBeVisible({ timeout: 90_000 });
	if (row.view || row.notFound) {
		const wanted = row.notFound ? page.getByText(NOT_FOUND).first() : page.locator(`[data-view="${row.view}"]`).first();
		await wanted.waitFor({ timeout: row.assert ? 15_000 : 6_000 }).catch(() => undefined);
	}
	const view = await page.locator('[data-view]').first().getAttribute('data-view').catch(() => null);
	const notFound = (await page.getByText(NOT_FOUND).count()) > 0;
	const stayed = new URL(page.url()).pathname === '/';
	const ok = stayed && (row.notFound ? notFound : row.view ? view === row.view : true);
	return { row, how, who, view, notFound, stayed, ok };
}

async function open(page: Page, row: Row, how: 'fresh' | 'hash'): Promise<void> {
	if (how === 'fresh') {
		await page.goto(`/${row.address}`, { waitUntil: 'domcontentloaded' });
		return;
	}
	await page.goto('/', { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-ready').or(page.getByTestId('tl-signed-out')).first()).toBeVisible({ timeout: 90_000 });
	await page.evaluate((hash) => { location.hash = hash; }, row.address);
}

async function runTable(page: Page, testInfo: TestInfo, rows: Row[], who: 'signed in' | 'signed out', how: 'fresh' | 'hash'): Promise<void> {
	const seen: Seen[] = [];
	for (const row of rows) {
		await open(page, row, how);
		seen.push(await look(page, row, how, who));
	}
	const table = seen.map((s) => `${s.ok ? 'ok ' : 'NO '} ${s.how.padEnd(5)} ${s.who.padEnd(10)} ${s.row.address.padEnd(70)} view=${s.view} notFound=${s.notFound} path-kept=${s.stayed}${s.row.assert ? '' : ' (observed)'}`).join('\n');
	await testInfo.attach(`where-it-leads-${who.replace(' ', '-')}-${how}.txt`, { body: table, contentType: 'text/plain' });
	// Signed out the timeline may show the visitor's page or the login; only "no blank page, same path" holds for every row.
	const broken = seen.filter((s) => !s.stayed || (who === 'signed in' && s.row.assert && !s.ok));
	expect(broken.map((s) => s.row.address), `rows that lead somewhere else:\n${table}`).toEqual([]);
}

/** A few rows per test, so that one slow address cannot use up the time of all of them. */
const CHUNK = 8;
const chunks: Row[][] = [];
for (let i = 0; i < ROWS.length; i += CHUNK) chunks.push(ROWS.slice(i, i + CHUNK));

for (const [n, rows] of chunks.entries()) {
	for (const how of ['fresh', 'hash'] as const) {
		// contract-test: direct surface=gui.web assertions=apps.navigation.hash-and-forwarding
		test(`timeline addresses, signed in, ${how}, part ${n + 1}`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
			test.setTimeout(10 * 60_000);
			skipWithoutCredentials(test, email, password, otpKey);
			await page.setViewportSize({ width: 1280, height: 800 });
			await loginToTestAccount(page);
			await runTable(page, testInfo, rows, 'signed in', how);
		});

		// contract-test: direct surface=gui.web assertions=apps.navigation.hash-and-forwarding
		test(`timeline addresses, signed out, ${how}, part ${n + 1}`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
			test.setTimeout(10 * 60_000);
			await page.setViewportSize({ width: 1280, height: 800 });
			await runTable(page, testInfo, rows, 'signed out', how);
		});
	}
}
