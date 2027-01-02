/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// contract-test-file: infrastructure
/**
 * Shared steps of the agentic coding look recordings (TASK-8904): the cloud spec
 * (real-inference-agentic-coding-look.spec.ts) and the machine spec
 * (real-inference-agentic-coding-look-machine.spec.ts) run the same edit turn and
 * assertions on a Project in a different location.
 */
import type { Locator, Page, TestInfo } from '@playwright/test';

const { expect } = require('@playwright/test');
const { focusMessageEditor, startNewChat, waitForAssistantMessage, deleteActiveChat } = require('./chat-test-helpers');
const { openInProjectControl } = require('./open-in-project');
const { realInferenceModel } = require('./real-inference-model');

/** Agentic multi-file coding: the complex test tier (backend/shared/testing/real_inference_models.json). */
const MODEL = realInferenceModel('complex');
export const MODEL_QUERY: string = MODEL.query;
export const MODEL_NAME: string = MODEL.displayName;
const TURN_TIMEOUT = 600_000;
const ROW_TOLERANCE_PX = 4;

/** What a person would write about this Project; automatic Project routing matches against it. */
export const PROJECT_DESCRIPTION = 'My workout app: a small plain JavaScript web app to log workouts and see the minutes.';

/** A normal request that does not name the Project. */
export const PROMPT_EDIT = 'In my workout app, add a weekly summary page: for each activity it shows the minutes of the last '
	+ '7 days. Put the logic in its own module with unit tests, give the page its own script and '
	+ 'stylesheet, link it from the main page and mention it in the README. Only change what is needed.';

/** Chats a run opens, deleted at its end. */
export class LookRun {
	readonly chats = new Set<string>();
	/** Commands the recording approved on the machine, like the user would. */
	approvedCommands = 0;
	private lastSocketOpen = 0;

	constructor(readonly page: Page, readonly testInfo: TestInfo) {}

	/** Socket tracking, browser send diagnostics, and the test model's own host only (no OpenRouter fallback). */
	async install(): Promise<void> {
		const { page } = this;
		page.on('websocket', () => { this.lastSocketOpen = Date.now(); });
		page.on('console', (message: { type: () => string; text: () => string }) => {
			const text = message.text();
			if (message.type() === 'debug') return;
			if (message.type() === 'error' || message.type() === 'warning'
				|| /Send|Senders|WebSocket|PreparedPrivacy|Admission|chat_turn|Outbox|ProjectAccess/i.test(text)) {
				console.log(`[agentic-look console ${message.type()}] ${text.slice(0, 400)}`);
			}
		});
		await page.addInitScript((modelId: string) => {
			const send = WebSocket.prototype.send;
			WebSocket.prototype.send = function (data) {
				if (typeof data === 'string' && data.includes('"chat_turn_admit"')) {
					const frame = JSON.parse(data);
					const request = frame.payload?.inference_request;
					if (frame.type === 'chat_turn_admit' && request) {
						const restrictions = request.model_routing_restrictions ?? {};
						request.model_routing_restrictions = { ...restrictions, disabled_ai_servers: {
							...restrictions.disabled_ai_servers, [modelId]: ['openrouter'] } };
						return send.call(this, JSON.stringify(frame));
					}
				}
				return send.call(this, data);
			};
		}, MODEL_QUERY);
	}

	async shot(name: string): Promise<void> {
		await this.testInfo.attach(name, { body: await this.page.screenshot(), contentType: 'image/png' });
	}

	async recordChat(): Promise<string> {
		const { page } = this;
		await expect.poll(() => page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1] ?? '', { timeout: 30_000 }).not.toBe('');
		const id = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1] ?? '';
		this.chats.add(id);
		return id;
	}

	/** Sends once no new WebSocket opened for 5 s: capability installs force reconnects after login. */
	async sendWithTestModel(prompt: string): Promise<void> {
		const { page } = this;
		await expect.poll(() => Date.now() - this.lastSocketOpen, {
			timeout: 60_000, message: 'the WebSocket settles after capability reconnects',
		}).toBeGreaterThan(5_000);
		const before = await page.getByTestId('message-user').count();
		await focusMessageEditor(page.getByTestId('message-editor'));
		await page.keyboard.press('End');
		await page.keyboard.insertText(`${prompt} @${MODEL_QUERY}`);
		const dropdown = page.getByTestId('mention-dropdown');
		await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL_NAME }).first()).toBeVisible({ timeout: 10_000 });
		await page.keyboard.press('Tab');
		await expect(dropdown).not.toBeVisible({ timeout: 3_000 });
		const button = page.getByTestId('message-field').getByTestId('composer-send-button');
		await expect(button).toBeEnabled();
		await button.click();
		await expect(page.getByTestId('message-user')).toHaveCount(before + 1, { timeout: 30_000 });
		await this.recordChat();
	}

	/** Waits for the turn to end (answer text, nothing busy for 8 s) and records how the cards streamed. */
	async waitForTurn(onFirstCards?: () => Promise<void>): Promise<StreamObservation> {
		const { page } = this;
		await waitForAssistantMessage(page, { timeout: TURN_TIMEOUT });
		const busy = page.locator('[data-testid="stop-processing-button"]:visible, [data-testid="typing-indicator"]:visible');
		const observed: StreamObservation = { liveCards: 0, maxCards: 0, diffCards: 0, rowViolations: [] };
		let idleSince = 0;
		let shotTaken = false;
		const turnEnded = expect.poll(async () => {
			const reply = lastAssistant(page);
			// A machine Project asks before it runs a command; the recording approves it like the user.
			const approve = page.getByTestId('remote-command-approve').filter({ visible: true });
			if (await approve.count() > 0) {
				// Bounded: a card answered meanwhile is gone, and the poll retries instead of waiting forever.
				await approve.first().click({ timeout: 10_000 });
				this.approvedCommands += 1;
			}
			const cards = codeCards(reply);
			const count = await cards.count();
			observed.maxCards = Math.max(observed.maxCards, count);
			observed.diffCards = Math.max(observed.diffCards, await reply.getByTestId('code-preview-diff').count());
			observed.liveCards = Math.max(observed.liveCards, await cards.and(page.locator('[data-status="processing"]')).count());
			if (count >= 2 && await busy.count() > 0) {
				// One atomic read: boundingBox() of a card that re-renders mid-stream waits forever
				// (cloud proof 5 Dec hung 10 min).
				// Cards of one run of fences share a row. Fences the reply wrote in separate steps, with
				// its own words between them, are separate rows by design; only cards with no text
				// between them must sit side by side.
				const rows = await cards.evaluateAll((elements) => elements.map((element, index) => {
					const previous = elements[index - 1];
					let textBetween = '';
					if (previous) {
						const range = document.createRange();
						range.setStartAfter(previous);
						range.setEndBefore(element);
						const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
						for (let node = walker.nextNode(); node; node = walker.nextNode()) {
							if (!range.intersectsNode(node) || node.parentElement?.closest('.group-header')) continue;
							textBetween += node.textContent ?? '';
						}
					}
					return { y: element.getBoundingClientRect().y, adjacent: Boolean(previous) && textBetween.trim() === '' };
				}));
				for (let i = 1; i < rows.length; i += 1) {
					if (rows[i].adjacent && Math.abs(rows[i].y - rows[i - 1].y) > ROW_TOLERANCE_PX) {
						observed.rowViolations.push(`cards ${i} and ${i + 1} with nothing between at y ${rows.map((row) => Math.round(row.y)).join(',')}`);
					}
				}
				if (!shotTaken && onFirstCards) { shotTaken = true; await onFirstCards(); }
			}
			if (await busy.count() > 0 || !(await hasAnswerText(page))) { idleSince = 0; return false; }
			idleSince ||= Date.now();
			return Date.now() - idleSince >= 8_000;
		}, { timeout: TURN_TIMEOUT, intervals: [250] }).toBe(true);
		await turnEnded.catch(async (error: Error) => {
			// Name what kept the turn open, so a failure says which signal never settled.
			const states = await busy.evaluateAll((elements) => elements.map((element) => {
				const box = element.getBoundingClientRect();
				const style = getComputedStyle(element);
				return `${element.getAttribute('data-testid')} at ${Math.round(box.x)},${Math.round(box.y)} `
					+ `${Math.round(box.width)}x${Math.round(box.height)} opacity=${style.opacity} `
					+ `text="${(element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160)}"`;
			}));
			const answer = (await lastAssistant(page).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
			await this.shot('turn-did-not-end');
			throw new Error(`${error.message}\nTurn state: busy=[${states.join('; ') || 'none'}], `
				+ `answer chars=${answer.length}, answer end="${answer.slice(-160)}"`);
		});
		const generatedBy = lastAssistant(page).getByTestId('generated-by');
		await expect(generatedBy).toBeVisible({ timeout: 120_000 });
		await expect(generatedBy, 'the persisted assistant model is the selected test model').toContainText(MODEL_NAME);
		return observed;
	}

	/** Gives the open Project page the description a person would write for it. */
	async describeProject(): Promise<void> {
		const header = this.page.getByTestId('project-workspace-header');
		await expect(header).toBeVisible({ timeout: 60_000 });
		await header.getByTestId('workspace-detail-description').click();
		await header.getByTestId('workspace-detail-description-input').fill(PROJECT_DESCRIPTION);
		await header.getByTestId('workspace-detail-description-save').click();
		await expect(header.getByTestId('workspace-detail-description')).toContainText(PROJECT_DESCRIPTION, { timeout: 30_000 });
	}

	/**
	 * A fresh chat sends PROMPT_EDIT, which does not name the Project. Asserts the Project focus
	 * activation, live code cards in one row while streaming, no invented folder card, no Project
	 * file tool entries, then: more than 5 files, the Projects folder tile that opens the Project;
	 * otherwise diff cards of the real file and fullscreen with "Open in Project". Ends with the
	 * Project link. Attaches the focus-activation, cards-streaming, finished-reply and tile or fullscreen shots.
	 */
	async editWithoutNamingProject(apiUrl: string, projectId: string, projectName: string): Promise<void> {
		const { page } = this;
		// A fresh chat starts from the app, not from inside the Project page (which has no composer).
		await page.goto('/', { waitUntil: 'domcontentloaded' });
		await expect(page.getByTestId('message-editor')).toBeVisible({ timeout: 60_000 });
		await startNewChat(page);
		expect(PROMPT_EDIT, 'the edit request does not name the Project').not.toContain(projectName);
		await this.sendWithTestModel(PROMPT_EDIT);
		const chatId = await this.recordChat();

		await expectFocusActivation(page, projectName);
		await this.shot('focus-activation');

		const observed = await this.waitForTurn(() => this.shot('cards-streaming'));
		const reply = lastAssistant(page);
		expect(observed.liveCards, 'files streamed as live code/diff cards').toBeGreaterThan(0);
		expect(observed.rowViolations, 'streaming code cards share one horizontal row, never stacked').toEqual([]);
		await expectFocusActivation(page, projectName);
		await expectNoFileToolEntries(reply);
		expect(await currentProjectId(page, apiUrl, chatId), 'the request focused the workout Project').toBe(projectId);

		// The owner removed the invented chat folder card (6 Dec); every file stays a code card
		// until the approved Projects folder preview replaces the group.
		await expect(reply.getByTestId('chat-project-folder-card'), 'no invented folder card').toHaveCount(0);

		// More than 5 files: the approved Projects folder tile replaces the card row
		// (projects.agentic.folder-card), so the reply is checked through the tile.
		const tile = lastAssistant(page).getByTestId('chat-reply-project-folder');
		if (await tile.count() > 0) {
			await this.expectProjectFolderTile(projectId, projectName);
		} else {
			await lastAssistant(page).scrollIntoViewIfNeeded();
			await this.shot('finished-reply');
			await this.expectCodeCards(projectId);
		}

		await page.goto(`/#chat-id=${encodeURIComponent(chatId)}`, { waitUntil: 'domcontentloaded' });
		const finalLink = lastAssistant(page).locator(`a[href*="project-id=${projectId}"]`).last();
		await expect(finalLink, 'the reply ends with a link to the Project').toBeVisible({ timeout: 120_000 });
		await finalLink.click();
		await expect(page.getByTestId('project-workspace-header').or(page.getByTestId('project-overview-panel')).first(),
			'the final link opens the Project').toBeVisible({ timeout: 60_000 });
	}

	/** A reply with more than 5 files: the Projects folder tile with the Project name, the file count,
	 * at most 5 rows, no code cards beside it, and its expand button opens the Project. */
	private async expectProjectFolderTile(projectId: string, projectName: string): Promise<void> {
		const { page } = this;
		const tile = lastAssistant(page).getByTestId('chat-reply-project-folder');
		await expect(tile, 'the folder tile shows the files of the reply').toBeVisible({ timeout: 30_000 });
		await tile.scrollIntoViewIfNeeded();
		await this.shot('finished-reply');
		await expect(tile, 'the tile names the Project').toContainText(projectName.split(':')[0]);
		const count = Number((await tile.innerText()).match(/(\d+) files/)?.[1] ?? 0);
		expect(count, 'the tile counts the files of the reply (more than 5)').toBeGreaterThan(5);
		const rows = tile.getByTestId('project-folder-child');
		expect(await rows.count(), 'the tile lists at most 5 top-level entries').toBeGreaterThan(0);
		expect(await rows.count()).toBeLessThanOrEqual(5);
		await expect(codeCards(lastAssistant(page)), 'the tile replaces the code card row').toHaveCount(0);
		await tile.getByTestId('result-preview-expand').click();
		await expect.poll(() => decodeURIComponent(page.url()), { timeout: 30_000 }).toContain(`project-id=${projectId}`);
		await expect(page.getByTestId('project-workspace-header').or(page.getByTestId('project-overview-panel')).first(),
			'the tile opens the Project').toBeVisible({ timeout: 60_000 });
		await this.shot('folder-tile-opens-project');
	}

	/** A reply with 5 files or fewer keeps its code cards: diff cards and code fullscreen with Open in Project. */
	private async expectCodeCards(projectId: string): Promise<void> {
		const { page } = this;
		const reply = lastAssistant(page);
		// Edits are diff cards showing the real file around the change, also in their fullscreen.
		const diffCards = codeCards(reply).filter({ has: page.getByTestId('code-preview-diff') });
		await expect(diffCards.first(), 'the edit changed an existing file').toBeVisible({ timeout: 30_000 });
		for (const text of await reply.getByTestId('code-preview-diff').allInnerTexts()) {
			expect(text, 'diffs show no raw hunk header').not.toMatch(/^@@/m);
			expect(text, 'diffs show no raw file header').not.toMatch(/^\+\+\+/m);
		}
		await diffCards.first().scrollIntoViewIfNeeded();
		await diffCards.first().click();
		const diffFullscreen = page.getByTestId('code-fullscreen-diff');
		await expect(diffFullscreen, 'edits show as the real file with the change').toBeVisible({ timeout: 30_000 });
		await expect(diffFullscreen.locator('[data-kind="added"]').first()).toBeVisible();
		await this.shot('changed-file-fullscreen');
		await page.keyboard.press('Escape');
		await expect(diffFullscreen).toBeHidden({ timeout: 15_000 });

		const card = codeCards(reply).filter({ hasNot: page.getByTestId('code-preview-diff') }).first();
		await card.scrollIntoViewIfNeeded();
		await card.click();
		await expect(page.getByTestId('code-fullscreen-code'), 'code fullscreen').toBeVisible({ timeout: 30_000 });
		const openInProject = await openInProjectControl(page);
		await expect(openInProject, 'fullscreen links to the file in the Project').toBeVisible();
		await this.shot('fullscreen');
		await openInProject.click();
		await expect.poll(() => decodeURIComponent(page.url()), { timeout: 30_000 }).toContain(`project-id=${projectId}`);
		await expect(page.getByTestId('project-workspace-header'), 'the Project opens').toBeVisible({ timeout: 60_000 });
	}

	/** Deletes the run's chats; a chat that is already gone is skipped. */
	async deleteChats(): Promise<void> {
		const { page } = this;
		for (const chatId of this.chats) {
			await page.goto(`/#chat-id=${chatId}`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
			const item = page.locator(`[data-testid="chat-item-wrapper"][data-chat-id="${chatId}"]`);
			if (await item.isVisible({ timeout: 15_000 }).catch(() => false)) await deleteActiveChat(page).catch(() => undefined);
		}
	}
}

export type StreamObservation = {
	liveCards: number; maxCards: number; diffCards: number; rowViolations: string[];
};

export function lastAssistant(page: Page): Locator {
	return page.getByTestId('message-assistant').last();
}

export function codeCards(scope: Locator): Locator {
	return scope.locator('[data-testid="embed-preview"][data-app-id="code"][data-skill-id="code"]');
}

async function hasAnswerText(page: Page): Promise<boolean> {
	const text = (await lastAssistant(page).innerText()).replace(/Activated ‘[^’]*’ focus mode/g, '').replace(/generated by[^\n]*/gi, '');
	return text.replace(/\s+/g, ' ').trim().length > 40;
}

export async function expectFocusActivation(page: Page, projectName: string): Promise<void> {
	// The activation is folded into the reply's grouped activity summary ("1 memory & 1 app & 1 focus"),
	// so the "Work on <Project>" focus pill above the composer is an equally valid proof of it.
	const activation = page.getByTestId('focus-mode-bar')
		.or(page.getByTestId('assistant-activity-summary-text'))
		.or(page.getByTestId('focus-pill-label')).filter({ hasText: projectName });
	await expect(activation.last(), `"Work on ${projectName}" activation in the chat`).toBeVisible({ timeout: 240_000 });
}

export async function expectNoFileToolEntries(reply: Locator): Promise<void> {
	await expect(reply.locator('[data-testid="embed-preview"][data-app-id="projects"][data-skill-id="change"]')).toHaveCount(0);
	await expect(reply.locator('[data-testid="embed-preview"][data-app-id="projects"][data-skill-id="create"]')).toHaveCount(0);
}

async function currentProjectId(page: Page, apiUrl: string, chatId: string): Promise<string> {
	return page.evaluate(async ({ api, id }) => {
		const response = await fetch(`${api}/v1/projects/focus/current?chat_id=${encodeURIComponent(id)}`, { credentials: 'include' });
		if (!response.ok) return '';
		const body = await response.json() as { focus?: { project_id?: string } | null };
		return body.focus?.project_id ?? '';
	}, { api: apiUrl, id: chatId });
}
