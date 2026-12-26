/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): workflows and "What it may do on its own" with one real
 * workflow and its real finished run (open weather provider, CI group workflow_weather).
 * Attaches `<state>-<theme>.png` for each design picture. The switch on the permission screen
 * is the workflow's own switch: turning it off there must hold after a reload.
 */
export {};
import type { Page, Route } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { attachShot, openTimeline, shootState } = require('./helpers/shoot-state');
const { FLOW_TITLE, seedWorkflow } = require('./helpers/seed-projects-tasks-workflows');

const { email, password, otpKey } = getTestAccount();
/** What the workflow calls the chat of its message, with rain and without. */
const CHAT_ANSWER = /^Berlin weather/;

// A retry would seed the same account a second time and prove nothing new.
test.describe.configure({ retries: 0 });
// The workflow runs in Berlin's time, so a device there shows its times as they were set.
test.use({ timezoneId: 'Europe/Berlin' });

// contract-test: tooling
test('timeline: workflows and permissions show and change real data', async ({ page }: { page: Page }) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (e) => {
		pageErrors.push(e.message.slice(0, 300));
		console.log(`[page error] ${(e.stack ?? e.message).slice(0, 900)}`);
	});
	const step = page.getByTestId('tl-workflow-step');
	const workflowId = await seedWorkflow(page, {
		run: true,
		// ── A step edited from elsewhere while its workflow is open is marked, and only that step ──
		whileOpen: async (id: string, setTime: (time: string) => Promise<void>) => {
			await page.setViewportSize({ width: 390, height: 844 });
			for (const [theme, time, words] of [['light', '08:30', 'Every day, 8:30'], ['dark', '07:00', 'Every day, 7:00']]) {
				await openTimeline(page, `view=workflow&workflow=${id}&theme=${theme}`, 'tl-workflow');
				await expect(step).toHaveCount(4, { timeout: 60_000 });
				await expect(step.first()).not.toContainText(words);
				await expect(page.locator('[data-testid="tl-workflow-step"][data-changed="true"]')).toHaveCount(0);
				await setTime(time);
				await expect(step.first()).toContainText(words, { timeout: 30_000 });
				await expect(step.first()).toContainText('Changed');
				await expect(page.locator('[data-testid="tl-workflow-step"][data-changed="true"]')).toHaveCount(1);
				await attachShot(page, `wedit-${theme}`);
			}
		}
	});

	// ── Workflows ──
	const steps = async () => {
		// Trigger, forecast, check, and the message that follows the check on an unnamed edge.
		await expect(page.getByTestId('tl-workflow-step')).toHaveCount(4, { timeout: 60_000 });
		await expect(page.getByTestId('tl-workflow-step').last()).toBeVisible();
		await expect(page.getByTestId('tl-title')).toHaveText('Workflow');
		await expect(page.getByTestId('tl-title').locator('svg'), 'the word alone, as drawn').toHaveCount(0);
		await expect(page.getByTestId('tl-workflow-step').filter({ hasText: 'Rain expected?' })).toHaveCount(1);
		// Plain words only: what is asked for, never names and values of the machine.
		await expect(step.nth(1).locator('em')).toHaveText('Berlin');
		await expect(step.last()).toContainText('Berlin weather: rain summary');
		for (const raw of ['Timezone', 'Europe/', 'Schedule:', '{{', '$nodes']) await expect(page.getByTestId('tl-workflow')).not.toContainText(raw);
	};
	const flowCard = async () => {
		await expect(page.locator(`[data-testid="tl-workflow-card"][data-workflow-id="${workflowId}"]`)).toBeVisible({ timeout: 60_000 });
	};
	await shootState(page, 'L_flow', 'view=workflows', 'tl-workflows', flowCard);
	await shootState(page, 'flow', 'view=workflows', 'tl-workflows', flowCard);
	const row = page.getByTestId(`tl-own-${workflowId}`).filter({ hasText: FLOW_TITLE });
	await shootState(page, 'own', 'view=own', 'tl-own', async () => {
		await expect(row).toBeVisible({ timeout: 60_000 });
		await expect(row.getByTestId(`tl-own-${workflowId}-switch`)).toBeChecked();
	});
	await shootState(page, 'wf1', `view=workflow&workflow=${workflowId}`, 'tl-workflow', steps);
	await shootState(page, 'L_wf', `view=workflow&workflow=${workflowId}`, 'tl-workflow', steps);
	// ── Values of earlier steps stand there by name in every text of a step, and no text leaves its box ──
	const detailAddress = new RegExp(`/v1/workflows/${workflowId}(\\?.*)?$`);
	const raw = '{{ $nodes.search_news.output.articles }}';
	const long = '{{ $nodes.search_news.output.articles_about_the_weather_in_all_of_the_places_that_were_asked_for }}';
	await page.route(detailAddress, async (route) => {
		if (route.request().method() !== 'GET') return route.continue();
		const answer = await route.fetch();
		const body = await answer.json();
		const { nodes, edges } = body.workflow.graph;
		Object.assign(body.workflow, { title: `${FLOW_TITLE} in {city}`, description: `Sends {"text":"the weather"} for ${raw}` });
		const named = (id: string) => nodes.find((n: { id: string }) => n.id === id);
		Object.assign(named('forecast'), { title: raw });
		named('forecast').config.input = { ...named('forecast').config.input, location: long };
		Object.assign(named('rain_check'), { title: null, config: { mode: 'ai', question: `Is one of ${raw} new?` } });
		Object.assign(named('report'), { title: `Report${'_about_everything'.repeat(5)} ${raw}` });
		named('report').config = { ...named('report').config, message: `${long} {place} {"note":"take an umbrella","timezone":"Europe/Berlin"} {{ $nodes.search_news.outp` };
		// The message stands in the narrow column under "Yes".
		for (const edge of edges) if (edge.from === 'rain_check') edge.branch = 'true';
		await route.fulfill({ response: answer, json: body });
	});
	const spokenSteps = async () => {
		await expect(step).toHaveCount(4, { timeout: 60_000 });
		await expect(step.nth(1).locator('b')).toHaveText('articles');
		await expect(step.nth(2).locator('b')).toHaveText('Is one of articles new?');
		await expect(page.getByTestId('tl-workflow-ways').getByTestId('tl-workflow-step')).toHaveCount(1);
		await expect(step.nth(3).locator('em')).toContainText('place take an umbrella search news');
		await expect(page.getByTestId('tl-workflow').locator('h1')).toHaveText(`${FLOW_TITLE} in city`);
		await expect(page.getByTestId('tl-workflow')).toContainText('Sends the weather for articles');
		for (const address of ['{', '}', '$nodes', 'Europe/', 'search_news', '.output']) await expect(page.getByTestId('tl-workflow')).not.toContainText(address);
		const outside = await step.evaluateAll((boxes: HTMLElement[]) =>
			boxes.flatMap((box) => {
				const room = box.getBoundingClientRect();
				return [...box.querySelectorAll('small, b, em')].flatMap((el) => {
					const range = document.createRange();
					range.selectNodeContents(el);
					const wide = [...range.getClientRects()].some((line) => line.left < room.left || line.right > room.right);
					return wide || room.right > innerWidth ? [el.textContent] : [];
				});
			})
		);
		expect(outside, 'texts that leave their box').toEqual([]);
	};
	await shootState(page, 'wf-values', `view=workflow&workflow=${workflowId}`, 'tl-workflow', spokenSteps);
	await shootState(page, 'L_wf-values', `view=workflow&workflow=${workflowId}`, 'tl-workflow', spokenSteps);
	await page.unroute(detailAddress);
	await shootState(page, 'wruns', `view=workflow&workflow=${workflowId}&tab=runs`, 'tl-workflow', async () => {
		// The run shows what the card of its chat shows. Nobody wrote a message there and its answer
		// is plain sentences, so that is the beginning of the answer. Its title is not in the picture.
		await expect(page.getByTestId('tl-workflow-run').first().getByTestId('tl-card-pic')).toHaveText(CHAT_ANSWER, { timeout: 90_000 });
		await expect(page.getByTestId('tl-workflow-run').first()).toContainText('Today');
		await expect(page.getByTestId('tl-workflow-run-now')).toHaveCSS('background-color', 'rgb(210, 73, 12)');
	});
	// ── A finished run opens the chat its message arrived in ──
	const runsAddress = new RegExp(`/v1/workflows/${workflowId}/runs(\\?.*)?$`);
	await openTimeline(page, `view=workflow&workflow=${workflowId}&tab=runs`, 'tl-workflow');
	const finished = page.getByTestId('tl-workflow-run').first();
	await expect(finished).toBeEnabled({ timeout: 90_000 });
	// The open page reads its runs again every few seconds.
	const listed = await (await page.waitForResponse((r) => r.request().method() === 'GET' && runsAddress.test(r.url()) && r.ok(), { timeout: 30_000 })).json();
	const chatId = Object.values(listed.runs[0].output_summary.deliveries as Record<string, { chat_id: string }>)[0].chat_id;
	await finished.click();
	const opened = page.locator(`[data-testid="tl-card-screen"][data-card-id="${chatId}"]`).first();
	await expect(opened).toBeVisible({ timeout: 30_000 });
	await expect(opened).toContainText(/Rain today|Berlin weather/, { timeout: 60_000 });
	await attachShot(page, 'run-chat-light');
	// ── The link under its message leads back to that run, here and not in the look of the current app ──
	// Pressed while the server has not said yet who this is: the press is kept and followed after that.
	let answerSession = (): void => {};
	const pressed = new Promise<void>((resolve) => (answerSession = resolve));
	await page.route('**/v1/auth/session', async (route: Route) => {
		await pressed;
		await route.continue();
	});
	await openTimeline(page, `day=day&card=${chatId}&mode=chat`, 'tl-card-screen');
	const back = page.getByTestId('tl-msg-assistant').getByRole('link', { name: 'View workflow run' });
	await expect(back).toBeVisible({ timeout: 90_000 });
	await expect(page.locator('[data-confirmed]')).toHaveAttribute('data-confirmed', 'false');
	await back.click();
	answerSession();
	await expect(page.locator(`[data-testid="tl-workflow"][data-workflow-id="${workflowId}"]`)).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId('tl-workflow-tab-runs')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator(`[data-testid="tl-workflow-run"][data-run-id="${listed.runs[0].id}"]`)).toBeInViewport({ timeout: 60_000 });
	expect(new URL(page.url()).pathname, 'it stays in the timeline').toBe('/dev/timeline');
	expect(page.context().pages(), 'no second tab').toHaveLength(1);
	await page.unroute('**/v1/auth/session');
	await attachShot(page, 'run-link-light');
	// ── A run that has only just started has no time yet: it says so instead of a day in 1970 ──
	await page.route(runsAddress, async (route) => {
		const answer = await route.fetch();
		const body = await answer.json();
		const [newest, ...older] = body.runs;
		const started = { ...newest, status: 'running', started_at: null, finished_at: null, completion_notification: null, node_runs: [], output_summary: null };
		await route.fulfill({ response: answer, json: { ...body, runs: [started, ...older] } });
	});
	await shootState(page, 'wrun-started', `view=workflow&workflow=${workflowId}&tab=runs`, 'tl-workflow', async () => {
		await expect(page.getByTestId('tl-workflow-run').first()).toHaveText('Running', { timeout: 60_000 });
	});
	await page.unroute(runsAddress);
	// ── A run that failed, was stopped or still works has no tick; one whose chat is gone leads nowhere ──
	await page.route(runsAddress, async (route) => {
		const answer = await route.fetch();
		const body = await answer.json();
		const [newest] = body.runs;
		const without = { ...newest, node_runs: [], output_summary: null, completion_notification: null };
		const gone = (newest.node_runs as { output_summary?: { chat_id?: string } }[]).map((n) =>
			n.output_summary?.chat_id ? { ...n, output_summary: { ...n.output_summary, chat_id: '00000000-0000-4000-8000-000000000000' } } : n
		);
		const runs = [
			{ ...without, id: 'run-failed', status: 'failed', error_summary: 'Step failed (WORKFLOW_NODE_TIMEOUT)' },
			{ ...without, id: 'run-stopped', status: 'cancelled' },
			{ ...without, id: 'run-working', status: 'running', finished_at: null },
			{ ...newest, id: 'run-chat-gone', node_runs: gone },
			newest
		];
		await route.fulfill({ response: answer, json: { ...body, runs } });
	});
	const failedColours: string[] = [];
	await shootState(page, 'wrun-states', `view=workflow&workflow=${workflowId}&tab=runs&day=day`, 'tl-workflow', async () => {
		const one = (id: string) => page.locator(`[data-testid="tl-workflow-run"][data-run-id="${id}"]`);
		for (const [id, words] of [['run-failed', 'Did not finish'], ['run-stopped', 'Did not finish'], ['run-working', 'Running']]) {
			await expect(one(id)).toContainText(words, { timeout: 60_000 });
			await expect(one(id).locator('.tick')).toHaveCount(0);
			await expect(one(id)).toBeDisabled();
		}
		await expect(page.getByTestId('tl-workflow')).not.toContainText('WORKFLOW_NODE_TIMEOUT');
		await expect(one('run-chat-gone').locator('.tick')).toBeVisible();
		await expect(one('run-chat-gone')).toBeDisabled();
		await expect(one('run-chat-gone').getByTestId('tl-card-pic')).toHaveCount(0);
		const top = async (id: string) => (await one(id).locator('.pic').first().boundingBox())?.y;
		failedColours.push(await one('run-failed').locator('.fail').evaluate((el: Element) => getComputedStyle(el).color));
		expect(await top('run-chat-gone'), 'pictures of one row stand at the same height').toBe(await top('run-working'));
		await expect(one(listed.runs[0].id).getByTestId('tl-card-pic')).toHaveText(CHAT_ANSWER, { timeout: 90_000 });
	});
	expect(failedColours, 'the drawn colour of the light and of the dark look').toEqual(['rgb(143, 58, 5)', 'rgb(255, 189, 141)']);
	await page.unroute(runsAddress);
	// ── Its planned run stands on the task board under the workflow's own name ──
	await shootState(page, 'tasks-run', 'view=tasks', 'tl-tasks', async () => {
		const planned = page.getByTestId('tl-task-column-todo').getByTestId('tl-task-card').filter({ hasText: FLOW_TITLE });
		await expect(planned).toHaveCount(1, { timeout: 60_000 });
		await expect(page.getByTestId('tl-tasks')).not.toContainText('UTC');
	});
	await openTimeline(page, `view=workflow&workflow=${workflowId}`, 'tl-workflow');
	await steps();
	// The daily time says everything already, so that step does not open; the forecast has its test.
	await expect(step.first()).not.toHaveAttribute('aria-expanded', /./);
	await step.nth(1).click();
	await expect(step.nth(1)).toHaveAttribute('aria-expanded', 'true');
	await page.getByTestId('tl-workflow-step-test').click();
	const outcome = page.locator('[data-node-id="forecast"] + .fields').getByRole('status');
	await expect(outcome).toContainText('Test finished', { timeout: 120_000 });
	await expect(outcome).not.toContainText(/\w+: (true|false|\d)/);
	await attachShot(page, 'step-open-light');

	// ── What it may do on its own: the switch is the workflow's own switch ──
	await openTimeline(page, 'view=own', 'tl-own');
	const saved = page.waitForResponse((r) => r.request().method() !== 'GET' && r.url().includes(workflowId) && r.ok(), { timeout: 30_000 });
	await row.click();
	await saved;
	await openTimeline(page, `view=workflow&workflow=${workflowId}`, 'tl-workflow');
	await steps();
	await expect(page.getByTestId('tl-workflow-switch')).not.toBeChecked();

	// ── From the list of workflows the laptop's back button names that list ──
	await page.setViewportSize({ width: 1280, height: 800 });
	await openTimeline(page, 'view=workflows', 'tl-workflows');
	await page.locator(`[data-testid="tl-workflow-card"][data-workflow-id="${workflowId}"]`).click();
	await expect(page.getByTestId('tl-workflow')).toBeVisible();
	await expect(page.getByTestId('tl-back-label')).toHaveText('Workflows');

	// ── An address without a workflow says so instead of loading for ever ──
	await openTimeline(page, 'view=workflow', 'tl-workflow');
	await expect(page.getByTestId('tl-workflow-none')).toHaveText('Workflow not found');

	expect(pageErrors).toEqual([]);
});
