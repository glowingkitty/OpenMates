/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
/**
 * Timeline interface (/dev/timeline): buttons that once did nothing or led to an empty screen. The
 * profile button inside Settings, a project file whose full view does not load, the three columns
 * of Tasks, "More" of an explained word, "Use this design" of slides, the test of a workflow step
 * that cannot be tested, and the chat pictures of a project. Real account, project,
 * chat and results. One spec per size: all sizes in one run fill the test machine's memory.
 */
import type { Browser, Locator, Page, Route } from '@playwright/test';
import type { Device } from './webkit-devices';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../../helpers/cookie-audit');
const { getTestAccount } = require('../../signup-flow-helpers');
const { skipWithoutCredentials } = require('../../helpers/env-guard');
const { attachShot, openTimeline } = require('./shoot-state');
const { FLOW_TITLE, createWorkflow, seedProjectsAndTasks } = require('./seed-projects-tasks-workflows');
const { storeFinishedChats } = require('./store-finished-chats');
const { IPHONE, launchWebkit, signedInDevice } = require('./webkit-devices');

const { email, password, otpKey } = getTestAccount();
const DESIGN = 'Quiet river';
const SLIDES = `<deck title="${DESIGN}" aspect="16:9" template="builtin:plain">
  <slide layout="title-and-content"><text role="title" x="80" y="60" w="1200" h="120">Autumn plans</text></slide>
  <slide><text role="title">Next steps</text></slide>
</deck>`;

/** The whole walk over these presses on one device, with a real account, project, chats and results. */
export async function deadPresses(first: Page, device: Device): Promise<void> {
	// Below the runner's own 20 minutes, so a stuck press is reported with its place.
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	let workflowId = '';
	const { projectId } = await seedProjectsAndTasks(first, async (cli: (args: string[], step: string) => Promise<unknown>, _apiUrl: string, home: string) => {
		workflowId = await createWorkflow(cli, home);
	});
	const at = Math.floor(Date.now() / 1000) - 600;
	const designId = randomUUID();
	const fence = '`'.repeat(3);
	const word = {
		id: randomUUID(), title: 'A river in France', question: 'Which river flows through Paris?', icon: 'map', category: 'general_knowledge', at,
		answer: 'It is the [Seine](wiki:Seine), and it reaches the sea at Le Havre.', embeds: []
	};
	const design = {
		id: randomUUID(), title: 'Slides for autumn', question: 'Show me a design for my slides', icon: 'presentation', category: 'general_knowledge', at: at - 60,
		answer: `${fence}json\n${JSON.stringify({ type: 'template', embed_id: designId })}\n${fence}\n\nThis one is calm.`,
		embeds: [{ id: designId, type: 'template', appId: 'slides', skillId: 'template', content: { type: 'template', title: DESIGN, slides_markup: SLIDES, slide_count: 2, aspect: '16:9' } }]
	};
	const helper = await first.context().newPage();
	await storeFinishedChats(helper, [word, design]);
	await helper.close();
	await first.goto('about:blank');

	const safari: Browser = await launchWebkit();
	try {
		const { context, page }: { context: { close(): Promise<void> }; page: Page } = await signedInDevice(safari, device);
		page.on('pageerror', (error) => console.log(`[page error] ${device.name}: ${String(error).slice(0, 300)}`));
		page.setDefaultTimeout(60_000);
		page.setDefaultNavigationTimeout(180_000); // the first page load of a fresh server
		const press = (target: Locator): Promise<void> => (device.touch ? target.tap() : target.click());

		await test.step(`the profile button inside Settings goes to its start page, ${device.name}`, async () => {
			await openTimeline(page, 'view=settings&set=interface/language&theme=light', 'tl-settings');
			await expect(page.getByTestId('tl-settings-page')).toHaveAttribute('data-page', 'interface/language');
			await press(page.getByTestId('tl-profile'));
			await expect(page.getByTestId('tl-title')).toHaveText('Settings');
			await expect(page.locator('[data-page="interface/language"]')).toHaveCount(0);
			await expect(page.getByTestId('tl-set-search')).toBeVisible();
		});

		await test.step(`only a step that can be tested offers the test, ${device.name}`, async () => {
			await openTimeline(page, `view=workflow&workflow=${workflowId}&theme=light`, 'tl-workflow');
			await expect(page.getByTestId('tl-workflow')).toContainText(FLOW_TITLE);
			const steps = page.getByTestId('tl-workflow-step');
			await expect(steps).toHaveCount(4, { timeout: 60_000 });
			// Only a step with something more to show opens: here the forecast with its test.
			const opening = page.locator('[data-testid="tl-workflow-step"][aria-expanded]');
			await expect(opening).toHaveCount(1, { timeout: 30_000 });
			await press(opening);
			await expect(opening).toHaveAttribute('aria-expanded', 'true');
			await expect(page.getByTestId('tl-workflow-step-test')).toHaveCount(1, { timeout: 30_000 });
			await expect(page.locator('[data-node-id="forecast"] + .fields').getByTestId('tl-workflow-step-test')).toBeVisible();
			await attachShot(page, `${device.name}-workflow-steps-open`);
		});

		await test.step(`the chats of a project have their picture, ${device.name}`, async () => {
			await openTimeline(page, `view=project&project=${projectId}&theme=light`, 'tl-project');
			const chats = page.getByTestId('tl-project-chat');
			await expect(chats).toHaveCount(2, { timeout: 60_000 });
			await chats.first().scrollIntoViewIfNeeded();
			for (const chat of await chats.all()) await expect(chat.getByTestId('tl-card-pic')).toHaveAttribute('data-picture', /./, { timeout: 60_000 });
			await attachShot(page, `${device.name}-project-chats`);
		});

		await test.step(`a file opens; one whose full view does not load says so and stays on the project, ${device.name}`, async () => {
			const fileOf = (name: string): Locator => page.getByTestId('tl-project-file').filter({ hasText: name }).getByTestId('embed-preview').first();
			const full = page.getByTestId('tl-file-fullscreen');
			const notice = page.getByTestId('tl-toast');
			await openTimeline(page, `view=project&project=${projectId}&theme=light`, 'tl-project');
			await expect(fileOf('Plumber offer')).toBeVisible({ timeout: 90_000 });
			await press(fileOf('Plumber offer'));
			await expect(full).toBeVisible({ timeout: 30_000 });
			await attachShot(page, `${device.name}-file-opened`);

			// A file of another kind: its view has not been loaded yet, so it can be refused.
			await openTimeline(page, `view=project&project=${projectId}&theme=light`, 'tl-project');
			await expect(fileOf('Budget')).toBeVisible({ timeout: 90_000 });
			// No connection: nothing new can be loaded.
			const refuse = (route: Route): Promise<void> => route.abort();
			await page.route('**/*', refuse);
			await press(fileOf('Budget'));
			await expect(notice).toHaveText('This could not be opened', { timeout: 30_000 });
			await expect(full).toHaveCount(0);
			await attachShot(page, `${device.name}-file-not-opened`);
			await page.unroute('**/*', refuse);

			// The connection is back: the second press opens it, without a reload.
			await expect(notice).toHaveCount(0, { timeout: 20_000 });
			await press(fileOf('Budget'));
			const second = await full.or(notice).first().waitFor({ timeout: 30_000 }).then(async () => ((await full.count()) ? 'it opens' : 'the notice stands there again'), () => 'nothing within 30 s');
			await attachShot(page, `${device.name}-file-second-press`);
			expect.soft(second, `${device.name}: the second press on a file that failed once`).toBe('it opens');
		});

		await test.step(`Tasks shows its three columns, and offers earlier ones only when there are any, ${device.name}`, async () => {
			await openTimeline(page, 'view=tasks&theme=light', 'tl-tasks');
			for (const column of ['todo', 'doing', 'done'])
				await expect(page.getByTestId(`tl-task-column-${column}`).getByTestId('tl-task-card').first()).toBeAttached({ timeout: 60_000 });
			await expect(page.getByTestId('tl-tasks-none')).toHaveCount(0);
			// Every finished task here was finished today.
			await expect(page.getByTestId('tl-tasks-show-earlier')).toHaveCount(0);
			await attachShot(page, `${device.name}-tasks-three-columns`);
			if (device.name === IPHONE.name) return;
			const done = await page.getByTestId('tl-task-column-done').boundingBox();
			expect(done && done.x + done.width, `${device.name}: Done is not cut off`).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
		});

		await test.step(`"More" of an explained word offers the report, ${device.name}`, async () => {
			await openTimeline(page, `card=${word.id}&mode=chat&theme=light`, 'tl-card-screen');
			const link = page.getByTestId('tl-msg-assistant').getByText('Seine').first();
			await expect(link).toBeVisible({ timeout: 90_000 });
			await press(link);
			const article = page.getByTestId('tl-article');
			await expect(article).toBeVisible({ timeout: 30_000 });
			await press(article.getByTestId('tl-full-more'));
			await expect(article.getByTestId('tl-full-menu')).not.toContainText('Nothing to do here');
			await attachShot(page, `${device.name}-word-menu`);
			await press(article.getByTestId('tl-full-report'));
			await expect(page.getByTestId('tl-report-sheet')).toBeVisible();
			await attachShot(page, `${device.name}-word-report`);
			await press(page.getByTestId('tl-report-close'));
			await expect(page.getByTestId('tl-report-sheet')).toHaveCount(0);
			await expect(article, 'closing the report leads back to the word').toBeVisible();
		});

		await test.step(`"More" of a result offers the report, and "Use this design" asks for it in the chat, ${device.name}`, async () => {
			await openTimeline(page, `card=${design.id}&mode=chat&theme=light`, 'tl-card-screen');
			// The chat's text display turns straight quotes into curly ones.
			const mine = page.getByTestId('tl-msg-user').filter({ hasText: new RegExp(`Use the design ["“]${DESIGN}["”]`) });
			await expect(page.getByTestId('slides-template-card').first()).toBeVisible({ timeout: 90_000 });
			const before = await mine.count();
			await press(page.getByTestId('slides-template-card').first());
			const result = page.getByTestId('tl-embed-full');
			await press(result.getByTestId('tl-full-more'));
			await attachShot(page, `${device.name}-result-menu`);
			await press(result.getByTestId('tl-full-report'));
			await expect(page.getByTestId('tl-report-sheet')).toBeVisible();
			await press(page.getByTestId('tl-report-close'));
			await expect(page.getByTestId('tl-report-sheet')).toHaveCount(0);
			await press(page.getByTestId('slides-template-use'));
			await expect(page.getByTestId('tl-embed-full')).toHaveCount(0);
			await expect.soft(mine, `${device.name}: the question stands in the chat once`).toHaveCount(before + 1, { timeout: 90_000 });
			await attachShot(page, `${device.name}-design-asked`);
		});
		await context.close();
	} finally {
		await safari.close();
	}
}
