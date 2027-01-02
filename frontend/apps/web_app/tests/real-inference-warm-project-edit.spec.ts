// proof-video: not_required reason=visual_smoke_not_needed (timing benchmark; the Playwright video and the final editor screenshot show each edit)
/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
export {};

/**
 * Warm Project edit timing with real inference (TASK-4218), in the `real_inference` CI group:
 * the job's own stack, the simple test model (backend/shared/testing/real_inference_models.json) and an E2B Project sandbox.
 *
 * A fresh Project gets index.html from a first (cold) turn that also starts the Project
 * sandbox. With the file open in a live editor in a second tab, four warm turns each ask
 * the test model to change the heading (typed at human speed). Per turn the spec logs one `[warm-project-edit]` JSON line
 * (click to admission, to context sent, to the pending preview in the open editor, to the
 * durable encrypted revision, and to the reply's code card first showing the new
 * heading) plus the browser's send-preparation phases. It asserts that
 * each warm edit appears as a pending change before the saved file settles and that the
 * open editor receives every edit. Timings are logged, not gated: CI hosts vary.
 *
 * Joined timeline (docs/proposals/project-edit-latency.md, step 0): per warm turn the spec
 * also reads the server's marks for that turn id (API frame arrival and handling, dispatch,
 * worker claim, context waits, model request and first output, block written, final chunk,
 * session release) from the dev-only turn timeline route and prints one `[turn-timeline]`
 * line with browser and server marks on the click clock (same host, epoch ms), sorted, with
 * the gap to the previous mark. Two further turns are measured: a natural sentence that the
 * named-edit grammar does not match (no file name, no edit verb) and a quick follow-up sent as
 * soon as the previous reply stopped streaming.
 *
 * Run: ci_coordinator.py submit --mode e2e --spec real-inference-warm-project-edit.spec.ts
 */

import type { Page } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const { allowE2bUpload, focusMessageEditor, waitForAssistantMessage } = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { naturalProjectName } = require('./helpers/project-names');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');
const { createWorkflowCliHome, removeWorkflowCliHome, loginWorkflowCliViaPair, runWorkflowCliJson, workflowApiUrl } =
	require('./helpers/workflow-cli-e2e-helpers');
const live = require('./helpers/live-collab');

type ContextPhase = 'routing' | 'details';
type Sample = {
	click: number;
	wire?: number;
	admission?: number;
	commitSent?: number;
	revisionVisible?: number;
	firstStreamFrame?: number;
	finalStreamFrame?: number;
	turn?: string;
	confirmedFocus?: boolean;
	offeredInventoryRevision?: string;
	admittedInventoryRevision?: string;
	inventoryVerifyRequests?: number;
	contextSent: Partial<Record<ContextPhase, number>>;
	contextAcknowledged: Partial<Record<ContextPhase, number>>;
};
type Phase = { phase: string; afterClickMs: number };

const MODEL = realInferenceModel('simple');
const MODEL_WIRE = new RegExp(`@ai-model:${MODEL.query}(?::${MODEL.host})?(?=\\s|$)`);
type WarmTurn = { text: string; title?: string; quick?: boolean; natural?: boolean; afterActivation?: boolean };
const WARM_TURNS: WarmTurn[] = [
	...['Evening menu', 'Weekly recipes', 'Meal plan', 'Sunday dinner'].map(title =>
		({ text: `Change the heading in index.html to "${title}".`, title })),
	// Not matched by the named-edit grammar: the ordinary focused route today.
	{ text: 'Could you rename the main title to "Weekend plans"?', title: 'Weekend plans', natural: true },
	// Sent as soon as the previous reply stopped streaming, without typing delay.
	{ text: 'Change the heading in index.html to "Family dinner".', title: 'Family dinner', quick: true },
];
const SERVER_FINAL_MARKS = ['warm_session_released', 'stream_final_chunk'];
// The request is typed like a person types it, then sent after a short pause, so the
// privacy scan the composer runs while typing (projects.agentic.warm-edit-pipeline) has
// the time it gets in real use. About 22 characters per second is fast typing.
const TYPING_DELAY_MS = 45;
const PAUSE_BEFORE_SEND_MS = 500;
const CHAT_CODE_CARD = '[data-testid="embed-preview"][data-app-id="code"]';

// The first edit in a newly activated Project chat (its own sandbox does not exist yet).
const AFTER_ACTIVATION_TURN: WarmTurn = {
	text: 'Change the heading in index.html to "Harvest dinner".', title: 'Harvest dinner', afterActivation: true,
};

/** A new chat of the Project: its composer carries the Project mention that activates the focus on send. */
async function openProjectChat(page: Page, projectId: string): Promise<void> {
	await page.goto(`/projects/${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('project-workspace-header')).toBeVisible({ timeout: 60_000 });
	await page.getByTestId('project-tab-folders').click();
	await page.getByTestId('project-folder-create-menu-button').click();
	await page.getByTestId('project-create-chat').click();
	await page.getByTestId('message-field').click();
	await expect(page.getByTestId('message-editor')).toBeVisible({ timeout: 30_000 });
	const access = page.getByTestId('message-editor').getByTestId('project-access-chip');
	await expect(access).toBeVisible({ timeout: 30_000 });
	if (await access.getAttribute('data-project-access-mode') === 'read') await access.click();
	await expect(access).toHaveAttribute('data-project-access-mode', 'read_write');
}

async function sendWithTestModel(page: Page, text: string, quick = false): Promise<number> {
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.press('End');
	await page.keyboard.insertText(` @${MODEL.query}`);
	const dropdown = page.getByTestId('mention-dropdown');
	await dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL.displayName }).first().click();
	await expect(dropdown).not.toBeVisible();
	// A quick follow-up is pasted and sent at once; it measures the session being free again.
	if (quick) await page.keyboard.insertText(` ${text}`);
	else await page.keyboard.type(` ${text}`, { delay: TYPING_DELAY_MS });
	const button = page.getByTestId('message-field').getByTestId('composer-send-button');
	await expect(button).toBeEnabled();
	// playwright-determinism: allow (a person pauses before Send; the typing-time privacy scan is measured under that real pause)
	if (!quick) await page.waitForTimeout(PAUSE_BEFORE_SEND_MS); // playwright-determinism: allow real pause before Send
	await watchReplyCard(page, text.match(/"([^"]+)"/)?.[1] ?? null);
	const click = Date.now();
	await button.click();
	return click;
}

type CardTimes = { cardAt?: number; titleAt?: number };

/** Record when the reply's streaming code card first appears, and first shows the new title. */
async function watchReplyCard(page: Page, title: string | null): Promise<void> {
	await page.evaluate(({ selector, title }) => {
		const state = window as Window & { __warmCard?: CardTimes; __warmCardObserver?: MutationObserver };
		state.__warmCardObserver?.disconnect();
		const before = document.querySelectorAll('[data-testid="message-assistant"]').length;
		const times: CardTimes = {};
		state.__warmCard = times;
		const check = () => {
			const replies = Array.from(document.querySelectorAll('[data-testid="message-assistant"]')).slice(before);
			for (const reply of replies) {
				for (const card of Array.from(reply.querySelectorAll(selector))) {
					times.cardAt ??= Date.now();
					if (title && !times.titleAt && card.textContent?.includes(title)) times.titleAt = Date.now();
				}
			}
			if (times.titleAt || (!title && times.cardAt)) state.__warmCardObserver?.disconnect();
		};
		state.__warmCardObserver = new MutationObserver(check);
		state.__warmCardObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
	}, { selector: CHAT_CODE_CARD, title });
}

async function replyCardTimes(page: Page): Promise<CardTimes> {
	return page.evaluate(() => (window as Window & { __warmCard?: CardTimes }).__warmCard ?? {});
}

async function prepPhases(page: Page): Promise<Phase[]> {
	return page.evaluate(() => {
		const state = window as Window & {
			__projectEditClickPerformance?: number;
			__openmatesSendPrepPhases?: Array<{ phase: string; ms: number }>;
		};
		const click = state.__projectEditClickPerformance ?? Number.POSITIVE_INFINITY;
		return (state.__openmatesSendPrepPhases ?? []).filter(mark => mark.ms >= click)
			.map(mark => ({ phase: mark.phase, afterClickMs: Math.round(mark.ms - click) }));
	});
}

/** Server marks for one turn (epoch ms), read from the dev-only turn timeline route. */
async function serverMarks(page: Page, apiUrl: string, turn: string): Promise<Record<string, number>> {
	let marks: Record<string, number> = {};
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline) {
		const response = await page.request.get(`${apiUrl}/v1/debug/turn-timeline/${encodeURIComponent(turn)}`);
		if (response.ok()) {
			marks = (await response.json()).marks ?? {};
			if (SERVER_FINAL_MARKS.some(name => name in marks)) return marks;
		} else if (response.status() !== 404) {
			throw new Error(`turn timeline read failed with HTTP ${response.status()}`);
		}
		await page.waitForTimeout(500); // playwright-determinism: allow poll interval of the server timeline read, not a UI wait
	}
	return marks;
}

type TimelineEntry = { mark: string; source: 'browser' | 'server'; afterClickMs: number; gapMs: number };

/** Browser and server marks on the click clock, sorted, each with the gap to the one before it. */
function joinTimeline(click: number, browser: Record<string, number | null | undefined>,
	server: Record<string, number>): TimelineEntry[] {
	const entries = [
		...Object.entries(browser).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
			.map(([mark, at]) => ({ mark, source: 'browser' as const, at })),
		...Object.entries(server).map(([mark, at]) => ({ mark, source: 'server' as const, at })),
	].sort((a, b) => a.at - b.at);
	let previous = click;
	return entries.map(({ mark, source, at }) => {
		const entry = { mark, source, afterClickMs: at - click, gapMs: at - previous };
		previous = at;
		return entry;
	});
}

// contract-test: supporting surface=gui.web assertions=projects.sandbox.write-back,projects.files.hosted-ciphertext-commit,live-collab.code.hosted-project-files,projects.agentic.warm-edit-pipeline,projects.agentic.edit-latency-timeline
test('times warm test-model edits of an open Project file through the encrypted saved revision', async ({ page }: { page: Page }) => {
	// Stack setup plus one cold and six warm turns, then an activation turn and its first edit, must fit the CI job cap.
	test.setTimeout(900_000);
	requireRealInference('Warm Project edit timing', process.env.PLAYWRIGHT_TEST_BASE_URL);
	const account = getTestAccount();
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	const apiUrl = workflowApiUrl();
	const apiHost = new URL(apiUrl).host;
	const projectName = naturalProjectName('Recipe planning');

	// Send only the test model's own host for these turns (no OpenRouter fallback).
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
	}, MODEL.query);
	await page.addInitScript(() => sessionStorage.setItem('openmates:send-prep-timing', '1'));

	const cliHome = createWorkflowCliHome('warm-project-edit');
	let sample: Sample | undefined;
	let projectId = '';
	let embedId = '';
	let chatId = '';
	page.on('request', request => {
		const url = new URL(request.url());
		if (!sample || url.host !== apiHost || url.pathname !== '/v1/projects/focus/current') return;
		if (url.searchParams.has('inventory_revision')) sample.inventoryVerifyRequests = (sample.inventoryVerifyRequests ?? 0) + 1;
	});
	const projectCommits = new Map<string, string>();
	page.on('websocket', socket => {
		socket.on('framesent', ({ payload }) => {
			if (!sample || typeof payload !== 'string') return;
			let frame;
			try { frame = JSON.parse(payload); } catch { return; }
			if (frame.type === 'chat_turn_admit' && frame.payload?.chat_id && (!chatId || frame.payload.chat_id === chatId)) {
				expect(frame.payload.inference_request?.message?.content ?? '').toMatch(MODEL_WIRE);
				chatId = frame.payload.chat_id;
				sample.wire = Date.now();
				sample.turn = frame.payload.turn_id;
				sample.offeredInventoryRevision = frame.payload.prepared_project_inventory_revision;
			}
			// Personal Projects: this browser commits the assistant's file revision itself.
			if (frame.type === 'commit_embed_revision' && frame.payload?.project_id === projectId
				&& (!embedId || frame.payload.embed_id === embedId)) {
				projectCommits.set(frame.payload.operation_id, frame.payload.embed_id);
				sample.commitSent ??= Date.now();
			}
			if (frame.type === 'chat_turn_context_ready' && frame.payload?.turn_id === sample.turn) {
				const phase = frame.payload.phase;
				if (phase === 'routing' || phase === 'details') sample.contextSent[phase as ContextPhase] ??= Date.now();
			}
		});
		socket.on('framereceived', ({ payload }) => {
			if (!sample || typeof payload !== 'string') return;
			let frame;
			try { frame = JSON.parse(payload); } catch { return; }
			if (frame.type === 'ai_message_update' && sample.wire && (!chatId || frame.payload?.chat_id === chatId)) {
				sample.firstStreamFrame ??= Date.now();
				if (frame.payload?.is_final_chunk === true) sample.finalStreamFrame ??= Date.now();
			}
			if (frame.type === 'chat_turn_preflight_ack' && frame.payload?.turn_id === sample.turn) {
				sample.admission = Date.now();
				const focus = frame.payload.project_focus;
				sample.confirmedFocus = focus?.project_id === projectId;
				sample.admittedInventoryRevision = sample.confirmedFocus && focus?.active === true
					&& typeof focus.inventory_revision === 'string' ? focus.inventory_revision : undefined;
			}
			if (frame.type === 'chat_turn_context_ack' && frame.payload?.turn_id === sample.turn) {
				const phase = frame.payload.phase;
				if (phase === 'routing' || phase === 'details') sample.contextAcknowledged[phase as ContextPhase] ??= Date.now();
			}
			if (frame.type === 'commit_embed_revision_result' && frame.payload?.status === 'committed'
				&& projectCommits.has(frame.payload.operation_id)) {
				embedId ||= projectCommits.get(frame.payload.operation_id) ?? '';
				sample.revisionVisible ??= Date.now();
			}
			// Cloud Projects: the sandbox write-back commits and tells every device.
			if (frame.type === 'embed_revision_committed' && frame.payload?.source === 'project_sandbox'
				&& frame.payload.project_id === projectId && (!embedId || frame.payload.embed_id === embedId)) {
				embedId ||= frame.payload.embed_id;
				sample.revisionVisible = Date.now();
			}
		});
	});

	// Content-free browser diagnostics: warnings, errors and send/Project lines, capped.
	let consoleLines = 0;
	page.on('console', message => {
		const text = message.text();
		if (consoleLines >= 400) return;
		if (message.type() === 'error' || message.type() === 'warning'
			|| /send|privacy|Project|context|preflight|turn/i.test(text)) {
			consoleLines += 1;
			console.log('[warm-edit-console]', message.type(), text.slice(0, 300));
		}
	});
	const logStall = async (index: number) => console.log('[warm-project-edit-stall]', JSON.stringify({
		index, wire: !!sample?.wire, admitted: !!sample?.admission, commitSent: !!sample?.commitSent,
		contextSent: Object.keys(sample?.contextSent ?? {}), contextAcknowledged: Object.keys(sample?.contextAcknowledged ?? {}),
		prepPhases: await prepPhases(page).catch(() => []),
	}));

	let filePage: Page | undefined;
	try {
		await loginWorkflowCliViaPair(page, apiUrl, cliHome, 'WARM_PROJECT_EDIT');
		// Cloud Project edits (warm VM, show-first preview) need the E2B upload consent; without it every edit takes the browser-only path.
		await allowE2bUpload(page);
		const created = await runWorkflowCliJson(apiUrl, cliHome, ['projects', 'create', projectName,
			'--write-policy', 'apply_and_show', '--personal'], 'create the disposable Project');
		projectId = created.project.project_id;
		expect(projectId).toMatch(/^[a-f0-9-]{36}$/);

		// The pairing above already signed this browser in.
		await openProjectChat(page, projectId);
		await page.evaluate(() => {
			document.addEventListener('click', event => {
				if (event.target instanceof Element && event.target.closest('[data-testid="composer-send-button"]')) {
					(window as Window & { __projectEditClickPerformance?: number }).__projectEditClickPerformance = performance.now();
				}
			}, { capture: true });
		});

		// Cold turn: creates index.html and starts the Project sandbox.
		sample = { click: 0, contextSent: {}, contextAcknowledged: {} };
		sample.click = await sendWithTestModel(page,
			'Create index.html in this Project containing exactly: <h1>Recipe planning</h1>');
		await expect.poll(() => sample?.revisionVisible, { timeout: 240_000,
			message: 'the cold turn saves index.html as an encrypted Project revision' }).toBeTruthy()
			.catch(async error => { await logStall(0); throw error; });
		console.log('[warm-project-edit]', JSON.stringify({ index: 0, cold: true,
			clickToDurableRevisionEventMs: sample.revisionVisible! - sample.click, prepPhases: await prepPhases(page) }));
		await waitForAssistantMessage(page, { timeout: 120_000 });
		await expect(page.getByTestId('message-assistant').last()).toHaveAttribute('data-streaming', 'false', { timeout: 120_000 });

		// Second tab: the file open in the live editor, recording when the pending preview shows.
		filePage = await page.context().newPage();
		// Content-free: which core gate decided each preview in the editor tab, with its time.
		// Its own cap: the chat tab's lines fill theirs before this tab opens.
		let fileConsoleLines = 0;
		filePage.on('console', message => {
			const text = message.text();
			if (fileConsoleLines < 400 && text.startsWith('[viewer-live-frame]')) {
				fileConsoleLines += 1;
				console.log('[warm-edit-file-console]', Date.now(), text.slice(0, 200));
			}
		});
		await filePage.addInitScript(() => window.localStorage.setItem('om_live_collaboration', '1'));
		await filePage.addInitScript(() => {
			const observed: Array<{ text: string; at: number }> = [];
			(window as Window & { __projectPreviewObservations?: typeof observed }).__projectPreviewObservations = observed;
			const observe = () => new MutationObserver(() => {
				const value = document.querySelector('[data-testid="project-edit-preview-source"]')?.textContent;
				if (value && value !== observed.at(-1)?.text) observed.push({ text: value, at: Date.now() });
			}).observe(document.body, { childList: true, subtree: true, characterData: true });
			if (document.body) observe();
			else document.addEventListener('DOMContentLoaded', observe, { once: true });
		});
		await filePage.goto(`/projects/${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
		await expect(filePage.getByTestId('project-workspace-header')).toBeVisible({ timeout: 60_000 });
		await filePage.getByTestId('project-tab-folders').click();
		const card = filePage.getByTestId('project-item-card').filter({ hasText: 'index.html' });
		await expect(card).toHaveCount(1, { timeout: 60_000 });
		await card.click();
		const viewer = filePage.getByTestId('project-embed-viewer');
		await expect(viewer.getByTestId('code-source-panel')).toContainText('Recipe planning', { timeout: 30_000 });
		await live.startLiveEditing(filePage, 'code');
		await expect(viewer.getByTestId('live-header-status')).toHaveAttribute('data-status', 'saved', { timeout: 45_000 });
		await page.bringToFront();

		let confirmedInventories = 0;
		let timelinesWithModel = 0;
		const measureEdit = async (index: number, turn: WarmTurn) => {
		const title = turn.title;
		const editor = viewer.getByTestId('code-editor-textarea');
		const before = await editor.textContent();
		sample = { click: 0, contextSent: {}, contextAcknowledged: {} };
		// A natural sentence names no new text: any change of the open file counts as shown.
		const shown = (title
			? editor.filter({ hasText: title }).waitFor({ state: 'visible', timeout: 60_000 })
			: expect.poll(() => editor.textContent(), { timeout: 60_000 }).not.toBe(before))
			.then(() => Date.now(), () => null);
		sample.click = await sendWithTestModel(page, turn.text, turn.quick);
		await expect.poll(() => sample?.revisionVisible, { timeout: 90_000,
			message: `warm edit ${index} saves an encrypted Project revision` }).toBeTruthy()
			.catch(async error => { await logStall(index); throw error; });
		const phases = await prepPhases(page);
		const confirmedInventory = Boolean(sample.admittedInventoryRevision
			&& (sample.admittedInventoryRevision === sample.offeredInventoryRevision
				|| phases.some(mark => mark.phase === 'project_inventory_verified')));
		if (confirmedInventory) {
			confirmedInventories += 1;
			expect(sample.inventoryVerifyRequests ?? 0, 'admission confirmation replaces the verification GET').toBe(0);
		}
		const fileShown = await shown;
		const previewAt = await filePage.evaluate(({ target, click }) =>
			(window as Window & { __projectPreviewObservations?: Array<{ text: string; at: number }> })
				.__projectPreviewObservations?.find(entry => entry.at >= click && (target === null || entry.text.includes(target)))
				?.at ?? null,
		{ target: title ?? null, click: sample.click });
		const at = (value?: number | null) => (value ? value - sample!.click : null);
		const card = await replyCardTimes(page);
		console.log('[warm-project-edit]', JSON.stringify({
			clickToFirstCardMs: at(card.cardAt), clickToFirstVisibleTitleMs: at(card.titleAt),
			index, natural: turn.natural ?? false, quick: turn.quick ?? false, afterActivation: turn.afterActivation ?? false,
			confirmedFocus: sample.confirmedFocus ?? false, confirmedInventory,
			inventoryVerifyRequests: sample.inventoryVerifyRequests ?? 0,
			clickToWireMs: at(sample.wire), clickToAdmissionMs: at(sample.admission),
			clickToRoutingContextMs: at(sample.contextSent.routing), clickToDetailsContextMs: at(sample.contextSent.details),
			clickToDetailsAckMs: at(sample.contextAcknowledged.details),
			previewMs: at(previewAt), clickToFileDisplayedMs: at(fileShown),
			clickToDurableRevisionEventMs: at(sample.revisionVisible), prepPhases: phases,
		}));
		expect(fileShown, 'the already-open Project file receives the assistant edit').not.toBeNull();
		if (title) {
			expect(previewAt, 'a pending authorized edit appears in the open editor').not.toBeNull();
			expect(previewAt!, 'the pending change appears before the saved editor contents').toBeLessThan(fileShown!);
		}
		await expect(filePage.getByTestId('project-edit-preview')).toHaveCount(0);
		await waitForAssistantMessage(page, { timeout: 60_000 });
		const reply = page.getByTestId('message-assistant').last();
		if (title) await expect(reply).toContainText(new RegExp(`Updated index[.]html[.]|${title}`, 'i'), { timeout: 60_000 });
		await expect(reply).toHaveAttribute('data-streaming', 'false', { timeout: 60_000 });

		// Step 0 of the latency plan: browser and server marks of this turn on one clock.
		const server = sample.turn ? await serverMarks(page, apiUrl, sample.turn) : {};
		if ('model_request' in server) timelinesWithModel += 1;
		console.log('[turn-timeline]', JSON.stringify({
			index, turn: sample.turn, natural: turn.natural ?? false, quick: turn.quick ?? false,
			afterActivation: turn.afterActivation ?? false,
			timeline: joinTimeline(sample.click, {
				browser_wire: sample.wire, browser_admission_ack: sample.admission,
				browser_context_routing_sent: sample.contextSent.routing,
				browser_context_details_sent: sample.contextSent.details,
				browser_context_details_ack: sample.contextAcknowledged.details,
				browser_first_stream_frame: sample.firstStreamFrame, browser_card: card.cardAt,
				browser_card_title: card.titleAt, browser_editor_preview: previewAt,
				browser_commit_sent: sample.commitSent, browser_revision_committed: sample.revisionVisible,
				browser_editor_saved: fileShown, browser_final_stream_frame: sample.finalStreamFrame,
			}, server),
		}));
		};
		for (const [offset, turn] of WARM_TURNS.entries()) await measureEdit(offset + 1, turn);

		// First edit after activation: a new chat of the same Project activates the focus with a first
		// message that touches no file, so this chat's sandbox does not exist yet. The edit session warms
		// in the background (after that turn and when the chat reads its focus); the first edit is then
		// typed at human speed and must show as fast as a warm one.
		await openProjectChat(page, projectId);
		chatId = '';
		sample = { click: 0, contextSent: {}, contextAcknowledged: {} };
		sample.click = await sendWithTestModel(page, 'Hello! In one sentence, say what you can help me with in this Project. Do not change any files.');
		await waitForAssistantMessage(page, { timeout: 120_000 });
		await expect(page.getByTestId('message-assistant').last()).toHaveAttribute('data-streaming', 'false', { timeout: 120_000 });
		console.log('[warm-project-edit]', JSON.stringify({ index: WARM_TURNS.length + 1, activation: true,
			clickToFinalStreamFrameMs: sample.finalStreamFrame ? sample.finalStreamFrame - sample.click : null }));
		await measureEdit(WARM_TURNS.length + 2, AFTER_ACTIVATION_TURN);
		expect(timelinesWithModel, 'the server turn timeline joins model marks to warm turns').toBeGreaterThan(0);
		await viewer.screenshot({ path: test.info().outputPath('final-live-project-editor.png') });
		expect(confirmedInventories, 'at least one warm save consumes the exact acknowledgement inventory').toBeGreaterThan(0);
	} finally {
		await filePage?.close().catch(() => undefined);
		if (projectId) {
			await runWorkflowCliJson(apiUrl, cliHome, ['projects', 'delete', projectId, '--confirm', projectId],
				'delete the disposable Project').catch(() => undefined);
		}
		removeWorkflowCliHome(cliHome);
	}
});
