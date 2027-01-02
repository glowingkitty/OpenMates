/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens
/**
 * "Make me a task" and "remember this" on the timeline: the server hands the finished task or memory
 * to a signed-in device, which encrypts and stores it. Each is asked once from the timeline with the
 * card left closed and once inside the opened chat, and ends with the real entry in Tasks or Memories,
 * still there after a reload. The words of the AI are prepared, everything after them is real.
 * Every message about these jobs is attached by its name only, to show where a missing entry stopped.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { watchQuestionFrames } = require('../helpers/timeline-question-frames');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-task-memory-jobs.spec.ts'));

type Where = 'from the timeline, card closed' | 'inside the opened chat';
type Kind = 'task' | 'memory';

const TITLES: Record<Kind, string> = { task: 'Buy window seals', memory: 'Favourite test colour' };
const QUESTIONS: Record<Kind, string> = {
	task: withMockMarker('Make me a task to buy window seals.', 'task_create_seals', 'fast'),
	memory: withMockMarker('Please save this as a memory: my favourite test colour is teal.', 'memory_write_undo', 'fast')
};
const ADDRESSES: Record<Kind, string> = { task: 'view=tasks', memory: 'view=settings&set=settings_memories' };

/** Notes the names of all messages about task and memory jobs, both ways. */
function noteJobFrames(page: Page): string[] {
	const notes: string[] = [];
	const note = (way: string) => ({ payload }: { payload: string | Buffer }) => {
		if (typeof payload !== 'string') return;
		const name = /"type":\s*"((?:task_update|memory_write)_job[a-z_]*)"/.exec(payload)?.[1];
		if (name) notes.push(`${way} ${name}`);
	};
	page.on('websocket', (socket) => {
		socket.on('framereceived', note('server:'));
		socket.on('framesent', note('page:'));
	});
	return notes;
}

async function openTimeline(page: Page, query = ''): Promise<void> {
	await page.goto(`/?day=day&theme=light&${query}`, { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-confirmed', 'true', { timeout: 90_000 });
}

/** The entries with this title in Tasks or Memories, after the page has read them. */
async function entries(page: Page, kind: Kind) {
	await openTimeline(page, ADDRESSES[kind]);
	if (kind === 'task') {
		await expect(page.getByTestId('tl-task-card').or(page.getByTestId('tl-tasks-none')).first()).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-tasks-error')).toHaveCount(0);
		return page.getByTestId('tl-task-card').filter({ hasText: TITLES.task });
	}
	const editor = page.getByTestId('memories-editor');
	await expect(editor).toHaveAttribute('data-page', 'list', { timeout: 60_000 });
	return editor.getByTestId('memory-row').filter({ hasText: TITLES.memory });
}

async function ask(page: Page, question: string): Promise<void> {
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.insertText(question);
	await page.getByTestId('tl-send').click();
}

/** Asks from the timeline and waits until the one new card is finished. The card stays closed. */
async function askOnTimeline(page: Page, question: string): Promise<string> {
	const cards = page.locator('[data-testid="tl-card"][data-card-id]');
	const ids = (): Promise<string[]> => cards.evaluateAll((all) => all.map((card) => card.getAttribute('data-card-id') ?? ''));
	const before = new Set(await ids());
	await ask(page, question);
	const added = async (): Promise<string[]> => [...new Set(await ids())].filter((id) => !before.has(id));
	await expect.poll(async () => (await added()).length, { message: 'one new card', timeout: 60_000 }).toBe(1);
	const [id] = await added();
	await expect(page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first()).toHaveAttribute('data-state', 'done', { timeout: 120_000 });
	await expect(page.getByTestId('tl-card-screen')).toHaveCount(0);
	return id;
}

async function askInOpenChat(page: Page, question: string): Promise<void> {
	const id = await askOnTimeline(page, withMockMarker('What is the capital of France?', 'chat_flow_capital', 'fast'));
	await page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first().click();
	const opened = page.getByTestId('tl-card-screen');
	await expect(opened).toHaveAttribute('data-card-id', id, { timeout: 30_000 });
	if ((await opened.getAttribute('data-mode')) !== 'chat') await page.getByTestId('tl-open-chat').click();
	const answers = page.getByTestId('tl-msg-assistant');
	await expect(answers).toHaveCount(1, { timeout: 30_000 });
	await ask(page, question);
	await expect(answers).toHaveCount(2, { timeout: 120_000 });
	await expect(answers.last()).not.toHaveAttribute('data-streaming', 'true', { timeout: 60_000 });
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

for (const kind of ['task', 'memory'] as const) {
	for (const where of ['from the timeline, card closed', 'inside the opened chat'] as Where[]) {
		// contract-test: tooling
		test(`timeline: a ${kind} asked for ${where} is really stored`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
			test.setTimeout(8 * 60_000);
			skipWithoutCredentials(test, email, password, otpKey);
			await page.setViewportSize({ width: 1280, height: 800 });
			const frames = noteJobFrames(page);
			const talk = watchQuestionFrames(page);
			try {
				await installE2EServerContentOverrideGate(page, 'timeline-task-memory-jobs');
				await loginToTestAccount(page);
				const before = await (await entries(page, kind)).count();
				await openTimeline(page);
				if (where === 'inside the opened chat') await askInOpenChat(page, QUESTIONS[kind]);
				else await askOnTimeline(page, QUESTIONS[kind]);
				await picture(page, testInfo, 'answered');

				// The device stores the entry by itself; leaving the page earlier would interrupt it.
				await expect
					.poll(() => frames.filter((f) => /^server: (task_update_job_persisted|memory_write_job_result_ack)$/.test(f)).length, {
						message: `the server confirms the stored ${kind}`, timeout: 60_000
					})
					.toBeGreaterThan(0);
				await expect(await entries(page, kind), `one ${kind} more, read after a reload`).toHaveCount(before + 1, { timeout: 60_000 });
				await picture(page, testInfo, `stored-${kind}`);
			} finally {
				await testInfo.attach('job-messages', { body: JSON.stringify(frames, null, 1), contentType: 'application/json' });
				console.log(`[JOBS] sending: ${talk.filter((f: { type: string }) => /^(chat_turn|chat_message|ai_task|error)/.test(f.type)).map((f: { sent: boolean; type: string; code?: string }) => `${f.sent ? 'page' : 'server'}: ${f.type}${f.code ? ` (${f.code})` : ''}`).slice(0, 40).join(' | ')}`);
				console.log(`[JOBS] ${kind} ${where}: ${frames.join(' | ') || 'no message about a job'}`);
			}
		});
	}
}
