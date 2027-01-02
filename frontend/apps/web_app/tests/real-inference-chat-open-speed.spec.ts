/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test helpers. */
// proof-audio: not_required reason=text chat open timing only, no audio is played or recorded
/**
 * Chat open speed in the isolated real-inference CI stack (TASK-3650).
 *
 * Real Claude Haiku 5.5 chats (the lane's model, helpers/real-inference-model.ts, set as the
 * account default through the CLI)
 * on one fresh CI account, like for like:
 *   - few embeds: short plain answers;
 *   - many embeds: answers with several code blocks (code embed previews) and a table.
 * Opens measured from the sidebar, each with a step breakdown:
 *   after-reply  right after a reply finished (leftover core work still running);
 *   cached       the same browser, chats already opened once (second pass);
 *   fresh-device a second, empty browser context of the same account.
 * Per open: click -> first readable frame (text visible, helpers/personal-devtest-web-timing.ts)
 * -> history settled; the fixed-name stage marks (openmates:open:*, openmates:rust:*) relative to
 * the click; layout shift after the first readable frame (CLS) and embed previews that appear
 * only after it, split into on screen (pop-in: a slot that first appears inside the visible chat
 * area after the first readable frame, with neither its card nor its final-size loading
 * placeholder before) and off screen (messages build their body lazily near the viewport, which
 * is not pop-in); WebSocket frame types sent and received during the open; the core Worker's
 * op, borrow and hold trace around the click; a reopen right after going offline and back
 * online (reconnect), which must show cached messages with no Try Again state.
 * The report (JSON + markdown table) is attached as chat-open-speed.{json,md}.
 *
 * Gates (owner, 19 Dec): cached opens show text well under 200 ms; no open shifts its text
 * after the first readable frame (CLS ~ 0), no embed preview pops in on screen, and no open
 * shows the Try Again error.
 * Run: ci_coordinator.py submit --mode e2e --spec real-inference-chat-open-speed.spec.ts
 */
import { writeFileSync } from 'node:fs';
import { armSelectedFrameProbe, takeSelectedFrameProbe } from './helpers/personal-devtest-web-timing';

const { test, expect } = require('./console-monitor');
const { createSignupLogger, createStepScreenshotter, getTestAccount } = require('./signup-flow-helpers');
const { focusMessageEditor, loginToTestAccount, startNewChat, declareTestState, createIsolatedBrowserContext } = require('./helpers/chat-test-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');
const { createWorkflowCliHome, removeWorkflowCliHome, loginWorkflowCliViaPair, runWorkflowCli, workflowApiUrl } =
	require('./helpers/workflow-cli-e2e-helpers');

// Seed model: the lane's model (Claude Haiku 5.5, Anthropic direct) set as the account default
// through the CLI, as real-inference-project-embed-follow-up does; prompts then go out from the
// composer without an @mention.
const MODEL = realInferenceModel('simple');
const ROW_SELECTOR = '[data-testid="activity-history-wrapper"] [data-testid="chat-item-wrapper"][data-chat-id]';
const CACHED_TEXT_BUDGET_MS = Number(process.env.CHAT_OPEN_CACHED_BUDGET_MS || '200');
const GATES = process.env.CHAT_OPEN_GATES !== '0';
const CHATS: { kind: 'few' | 'many'; prompt: string }[] = [
	{ kind: 'few', prompt: 'Name three colours of the rainbow, comma separated, nothing else.' },
	{ kind: 'many', prompt: 'Show five tiny hello world programs, one each in Python, JavaScript, Rust, Go and Bash, each in its own fenced code block with a one-line explanation, then a markdown table comparing the five languages by typing and speed.' },
	{ kind: 'few', prompt: 'Give me three short tips for sleeping better.' },
	{ kind: 'many', prompt: 'Write three small Python functions (fibonacci, is_prime, reverse_words), each in its own fenced code block, then show a SQL query and a JSON example, each in its own fenced code block.' },
];


type Open = Record<string, unknown> & { label: string; kind: string; first_readable_ms: number | null };

/** Records WebSocket frame types with their time, for the per-open frame summary. */
function watchFrames(page: any, frames: { at: number; dir: 'in' | 'out'; type: string }[]): void {
	page.on('websocket', (socket: any) => {
		const record = (dir: 'in' | 'out') => (frame: any) => {
			try {
				const type = JSON.parse(String(frame.payload))?.type;
				if (typeof type === 'string' && /^[a-z_]{1,60}$/.test(type)) frames.push({ at: Date.now(), dir, type });
			} catch { /* Binary or non-JSON frames carry no type. */ }
		};
		socket.on('framereceived', record('in'));
		socket.on('framesent', record('out'));
	});
}

/** Browser console lines of the send path, kept for the report when a send is rejected. */
const sendConsole: string[] = [];
function watchSendConsole(page: any): void {
	page.on('console', (message: any) => {
		const text = String(message.text());
		if (message.type() === 'error' || message.type() === 'warning' || /handleSend|send|privacy|model selection|offline/i.test(text))
			sendConsole.push(`${new Date().toISOString()} ${message.type()} ${text.slice(0, 400)}`);
	});
}

async function sendWithModel(page: any, prompt: string, log: (line: string) => void): Promise<string> {
	await startNewChat(page, log);
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.insertText(prompt);
	await expect(page.getByTestId('message-editor')).toContainText(prompt);
	await page.locator('[data-action="send-message"]').click();
	// The local privacy check can hold a send on a false alarm (it marked "plus" as personal data,
	// TASK-1767, and Keep all did not stop the next send from flagging it again). The banner says
	// "press send again to hide it": the spec does that, so seeding never stalls on such a hold, and
	// records what was marked.
	const banner = page.getByTestId('pii-warning-banner');
	const accepted = page.getByTestId('message-user').last();
	await expect(banner.or(accepted)).toBeVisible({ timeout: 20_000 });
	if (await banner.isVisible()) {
		const held = (await page.locator('[data-testid="pii-highlight"]').allInnerTexts()).join(', ');
		log(`privacy check held the send (marked: ${held}); sending again so it is hidden`);
		sendConsole.push(`${new Date().toISOString()} spec privacy hold on: ${held}`);
		await page.locator('[data-action="send-message"]').click();
	}
	await expect(page).toHaveURL(/chat-id=[a-zA-Z0-9-]+/, { timeout: 20_000 });
	// A rejected send restores the prompt into the composer and shows no user message.
	await expect(page.getByTestId('message-user').last(), 'send was accepted (browser console: send-console.txt)').toBeVisible({ timeout: 20_000 });
	await expect(page.getByTestId('message-user').last().getByText('Sending...')).not.toBeVisible({ timeout: 30_000 });
	const generatedBy = page.getByTestId('message-assistant').last().getByTestId('generated-by');
	await expect(generatedBy).toBeVisible({ timeout: 180_000 });
	await expect(generatedBy).toContainText(MODEL.generatedBy);
	const chatId = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1];
	if (!chatId) throw new Error('No chat id after send');
	return chatId;
}

async function ensureSidebar(page: any): Promise<void> {
	const sidebar = page.getByTestId('activity-history-wrapper');
	if (!(await sidebar.isVisible())) await page.getByTestId('sidebar-toggle').click();
	await page.locator(ROW_SELECTOR).first().waitFor({ state: 'visible', timeout: 45_000 });
}

/**
 * Core Worker events of one open (workerTrace.ts: op in/out, draft-borrow holds, deferred and
 * flushed page requests), in ms relative to the click. Fixed names only.
 */
async function workerTrace(page: any, clickEpoch: number | null): Promise<string[]> {
	if (clickEpoch === null) return [];
	for (const worker of page.workers()) {
		const raw = await worker.evaluate(() => (globalThis as any).__openmatesWorkerTrace ?? null).catch(() => null);
		if (typeof raw !== 'string') continue;
		return (JSON.parse(raw) as { at: number; ev: string; name: string }[])
			.filter(e => e.at >= clickEpoch - 50 && e.at <= clickEpoch + 3_000)
			.map(e => `${Math.round(e.at - clickEpoch)} ${e.ev}${e.name ? ' ' + e.name : ''}`);
	}
	return ['(no core worker trace)'];
}

/** Opens one chat from the sidebar and returns its measured breakdown. */
async function measureOpen(page: any, frames: { at: number; dir: string; type: string }[], chatId: string, label: string, kind: string): Promise<Open> {
	await ensureSidebar(page);
	const row = page.locator(`${ROW_SELECTOR}[data-chat-id="${chatId}"]`);
	await row.scrollIntoViewIfNeeded();
	await page.evaluate(armSelectedFrameProbe, { rowSelector: ROW_SELECTOR, chatId, timeoutMs: 20_000 });
	await page.evaluate(() => {
		const w = window as any;
		// Recent-window replay reasons (fixed names, no content) explain cache-hit misses.
		if (!Object.getOwnPropertyDescriptor(w, '__openmatesRecentReplayDiagnosticsEnabled')) {
			Object.defineProperty(w, '__openmatesRecentReplayDiagnosticsEnabled', { value: true, writable: true, configurable: true });
		}
		w.__openSpeedReplayBefore = JSON.parse(Object.getOwnPropertyDescriptor(w, '__openmatesRecentReplayDiagnostics')?.value ?? '[]');
		// Recent-window events since the previous measured open ended (what dropped the window in between).
		w.__openSpeedReplayBetween = w.__openSpeedReplayEndLength === undefined || w.__openSpeedReplayBefore.length >= 64 ? []
			: w.__openSpeedReplayBefore.slice(w.__openSpeedReplayEndLength);
		// An embed slot is shown once it holds its card or its final-size loading placeholder.
		w.__openSpeedSlotElements = (root: Element | null | undefined): Element[] => {
			if (!root) return [];
			const hosts = [...root.querySelectorAll('[data-embed-loading-placeholder-host]')];
			const cards = [...root.querySelectorAll('[data-embed-id]')].filter(el => !el.parentElement?.closest('[data-embed-id]')
				&& !hosts.some(h => h.parentElement && h.parentElement.contains(el)));
			return [...hosts, ...cards];
		};
		w.__openSpeedSlots = (root: Element | null | undefined) => w.__openSpeedSlotElements(root).length;
		// Messages build their body when they come near the viewport, so a slot that first
		// appears above or below the visible area is lazy rendering, not pop-in. A late slot
		// counts as visible pop-in when it appears inside the visible chat area.
		w.__openSpeedSeen = new WeakSet<Element>();
		w.__openSpeedHeldSlots = new WeakSet<Element>();
		// Contentless element label for diagnostics: tag, test id or first class, embed type,
		// and the index and role of its message.
		w.__openSpeedLabel = (node: Node | null): string => {
			const el = node instanceof Element ? node : node?.parentElement;
			if (!el) return 'none';
			const msg = el.closest('[data-message-id]');
			const all = [...document.querySelectorAll('[data-testid="chat-history-content"] [data-message-id]')];
			const own = el.getAttribute('data-testid') ?? (typeof el.className === 'string' ? el.className.split(' ')[0] : '');
			const type = el.closest('[data-embed-type]')?.getAttribute('data-embed-type') ?? '';
			return `${el.tagName.toLowerCase()}.${own}${type ? `[${type}]` : ''}@m${msg ? all.indexOf(msg) : -1}${msg?.getAttribute('data-role') ? ':' + msg.getAttribute('data-role') : ''}`;
		};
		w.__openSpeedOnScreen = (el: Element) => {
			const r = el.getBoundingClientRect();
			const scroller = el.closest('[data-testid="chat-history-container"]') ?? document.querySelector('[data-testid="chat-history-content"]')?.parentElement;
			const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
			return r.bottom > Math.max(0, view.top) && r.top < Math.min(window.innerHeight, view.bottom) && r.height > 0;
		};
		const state = w.__openSpeed = { clickAt: null as number | null, firstAt: null as number | null, shifts: [] as { at: number; value: number; sources: string[] }[], lateLabels: [] as string[], msgHeights: new Map<Element, number>(), heightChanges: [] as string[], blockHeights: new Map<Element, number>(), blockChanges: [] as string[], slotMounts: [] as string[],
			embedsAtFirst: 0, cardsAtFirst: 0, maxEmbeds: 0, lateVisible: 0, lateOffscreen: 0, placeholdersAtFirst: 0, heightAtFirst: 0, lastChange: null as number | null, sig: '', done: false, observer: null as PerformanceObserver | null };
		state.observer = new PerformanceObserver((list) => {
			for (const entry of list.getEntries() as any[]) state.shifts.push({ at: entry.startTime, value: entry.value,
				sources: (entry.sources ?? []).slice(0, 4).map((src: any) => `${w.__openSpeedLabel(src.node)} dy${Math.round((src.currentRect?.y ?? 0) - (src.previousRect?.y ?? 0))}`) });
		});
		state.observer.observe({ type: 'layout-shift', buffered: false });
		document.addEventListener('click', () => { state.clickAt = performance.now(); }, { capture: true, once: true });
		const tick = () => {
			if (state.done) return;
			if (state.clickAt !== null) {
				const history = document.querySelector('[data-testid="chat-history-content"]');
				const slotElements: Element[] = w.__openSpeedSlotElements(history);
				const embeds = slotElements.length;
				for (const el of slotElements) {
					if (w.__openSpeedSeen.has(el)) continue;
					w.__openSpeedSeen.add(el);
					// A card that takes the place of a placeholder already shown is the approved fade-in,
					// not a pop-in; a placeholder that itself appears late still counts.
					const isHost = el.hasAttribute('data-embed-loading-placeholder-host');
					if (isHost && el.parentElement) w.__openSpeedHeldSlots.add(el.parentElement);
					if (!isHost) {
						let held = false;
						for (let a = el.parentElement; a && a !== history; a = a.parentElement) if (w.__openSpeedHeldSlots.has(a)) { held = true; break; }
						if (held) continue;
					}
					if (state.slotMounts.length < 24) state.slotMounts.push(`${Math.round(performance.now() - (state.clickAt as number))}ms ${w.__openSpeedLabel(el)}${el.closest('p') ? ' in-paragraph' : ''}`);
					if (state.firstAt === null) continue;
					if (w.__openSpeedOnScreen(el)) {
						state.lateVisible++;
						if (state.lateLabels.length < 12) state.lateLabels.push(`${Math.round(performance.now() - state.firstAt)}ms ${w.__openSpeedLabel(el)}`);
					}
					else state.lateOffscreen++;
				}
				// Per-message height changes after the click (contentless: index, time, delta, on screen).
				const messageEls = [...(history?.querySelectorAll('[data-message-id]') ?? [])];
				messageEls.forEach((el, index) => {
					const h = Math.round(el.getBoundingClientRect().height);
					const prev = state.msgHeights.get(el);
					state.msgHeights.set(el, h);
					if (prev === undefined || prev === h || state.heightChanges.length >= 24) return;
					const at = Math.round(performance.now() - (state.clickAt as number));
					state.heightChanges.push(`${at}ms m${index} ${prev}->${h}${w.__openSpeedOnScreen(el) ? ' on-screen' : ''}`);
				});
				// Block-level changes inside the messages (top-level document children), to name what resizes.
				messageEls.forEach((msgEl, index) => {
					const root = msgEl.querySelector('.ProseMirror');
					if (!root) return;
					[...root.children].forEach((block, b) => {
						const h = Math.round(block.getBoundingClientRect().height);
						const prev = state.blockHeights.get(block);
						state.blockHeights.set(block, h);
						const at = Math.round(performance.now() - (state.clickAt as number));
						if (state.blockChanges.length >= 40) return;
						if (prev === undefined) {
							if (h > 150) state.blockChanges.push(`${at}ms m${index} b${b} new ${h} ${w.__openSpeedLabel(block)}`);
						} else if (Math.abs(prev - h) > 20) {
							state.blockChanges.push(`${at}ms m${index} b${b} ${prev}->${h} ${w.__openSpeedLabel(block)}`);
						}
					});
				});
				const messages = messageEls.length;
				const height = Math.round(history?.getBoundingClientRect().height ?? 0);
				const sig = `${messages}:${embeds}:${height}`;
				if (sig !== state.sig) { state.sig = sig; state.lastChange = performance.now(); }
				state.maxEmbeds = Math.max(state.maxEmbeds, embeds);
			}
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
	const clickWall = Date.now();
	await row.click();
	const first = await page.evaluate(takeSelectedFrameProbe);
	await page.evaluate((firstMs: number | null) => {
		const s = (window as any).__openSpeed;
		if (firstMs === null || s.clickAt === null) return;
		s.firstAt = s.clickAt + firstMs;
		const history = document.querySelector('[data-testid="chat-history-content"]');
		s.embedsAtFirst = (window as any).__openSpeedSlots(history);
		for (const el of (window as any).__openSpeedSlotElements(history)) {
			(window as any).__openSpeedSeen.add(el);
			if (el.hasAttribute('data-embed-loading-placeholder-host') && el.parentElement) (window as any).__openSpeedHeldSlots.add(el.parentElement);
		}
		s.cardsAtFirst = history?.querySelectorAll('[data-embed-id]').length ?? 0;
		s.placeholdersAtFirst = history?.querySelectorAll('[data-embed-loading-placeholder-host]').length ?? 0;
		s.heightAtFirst = Math.round(history?.getBoundingClientRect().height ?? 0);
	}, first.click_to_readable_frame_ms);
	await page.waitForFunction(() => {
		const s = (window as any).__openSpeed;
		return s.lastChange !== null && performance.now() - s.lastChange > 1500;
	}, null, { timeout: 30_000 }).catch(() => null);
	const result = await page.evaluate(() => {
		const s = (window as any).__openSpeed;
		s.done = true; s.observer?.disconnect();
		const history = document.querySelector('[data-testid="chat-history-content"]');
		const after = (t: number | null) => s.shifts.filter((e: { at: number }) => t !== null && e.at >= t).reduce((sum: number, e: { value: number }) => sum + e.value, 0);
		const marks: Record<string, number> = {};
		for (const m of performance.getEntriesByType('mark')) {
			if (!m.name.startsWith('openmates:') || s.clickAt === null || m.startTime < s.clickAt - 5 || m.startTime > s.clickAt + 15000) continue;
			const name = m.name.replace('openmates:', '');
			if (!(name in marks)) marks[name] = Math.round(m.startTime - s.clickAt);
		}
		return {
			settled_ms: s.lastChange !== null && s.clickAt !== null ? Math.round(s.lastChange - s.clickAt) : null,
			cls_after_click: Number(after(s.clickAt).toFixed(4)),
			cls_after_first_readable: Number(after(s.firstAt).toFixed(4)),
			embeds_at_first_readable: s.embedsAtFirst,
			placeholders_at_first_readable: s.placeholdersAtFirst,
			embeds_final: (window as any).__openSpeedSlots(history),
			late_visible_slots: s.lateVisible,
			late_offscreen_slots: s.lateOffscreen,
			late_visible_labels: s.lateLabels,
			message_height_changes: s.heightChanges,
			block_height_changes: s.blockChanges,
			embed_slot_mounts: s.slotMounts,
			shifts_after_first_readable: s.shifts.filter((e: { at: number }) => s.firstAt !== null && e.at >= s.firstAt)
				.slice(0, 8).map((e: { at: number; value: number; sources: string[] }) => `${Math.round(e.at - s.firstAt)}ms ${e.value.toFixed(4)} ${e.sources.join(' | ')}`),
			cards_at_first_readable: s.cardsAtFirst ?? 0,
			cards_final: history?.querySelectorAll('[data-embed-id]').length ?? 0,
			height_growth_after_first_readable: Math.round(history?.getBoundingClientRect().height ?? 0) - s.heightAtFirst,
			history_source: document.documentElement.dataset.rustCoreHistorySource ?? null,
			replay: (() => {
				const before: string[] = (window as any).__openSpeedReplayBefore ?? [];
				const after: string[] = JSON.parse(Object.getOwnPropertyDescriptor(window, '__openmatesRecentReplayDiagnostics')?.value ?? '[]');
				(window as any).__openSpeedReplayEndLength = after.length;
				return after.length < 64 ? after.slice(before.length) : after.slice(-16);
			})(),
			replay_between: (window as any).__openSpeedReplayBetween ?? [],
			click_epoch: s.clickAt === null ? null : performance.timeOrigin + s.clickAt,
			has_retry: !!document.querySelector('[data-testid="active-chat-history-retry"]'),
			marks,
		};
	});
	const worker = await workerTrace(page, result.click_epoch as number | null);
	const window = frames.filter(f => f.at >= clickWall && f.at - clickWall < 15_000);
	const frameCounts: Record<string, number> = {};
	for (const f of window) frameCounts[`${f.dir}:${f.type}`] = (frameCounts[`${f.dir}:${f.type}`] ?? 0) + 1;
	return { label, kind, first_readable_ms: first.click_to_readable_frame_ms, outcome: first.outcome, ...result, frames: frameCounts, worker };
}

function median(values: (number | null)[]): number | null {
	const v = values.filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
	if (!v.length) return null;
	return v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2);
}

function markdown(opens: Open[]): string {
	const groups = new Map<string, Open[]>();
	for (const o of opens) groups.set(`${o.label}/${o.kind}`, [...(groups.get(`${o.label}/${o.kind}`) ?? []), o]);
	const lines = ['| open | n | first text (median ms) | settled (median ms) | max CLS after text | late embeds on screen | late embeds off screen |', '|---|---|---|---|---|---|---|'];
	for (const [key, list] of groups) {
		lines.push(`| ${key} | ${list.length} | ${median(list.map(o => o.first_readable_ms))} | ${median(list.map(o => o.settled_ms as number))} | ${Math.max(...list.map(o => o.cls_after_first_readable as number))} | ${list.reduce((n, o) => n + (o.late_visible_slots as number), 0)} | ${list.reduce((n, o) => n + (o.late_offscreen_slots as number), 0)} |`);
	}
	return lines.join('\n');
}

// contract-test: direct surface=gui.web assertions=chat-navigation.open.local-first-coherent,chat-navigation.open.visible-embed-previews,chats.open.cache-first-after-reconnect
test('opening a chat shows its text at once and nothing shifts afterwards', async ({ page, browser }: { page: any; browser: any }, testInfo: any) => {
	test.setTimeout(20 * 60 * 1000);
	requireRealInference('chat open speed', process.env.PLAYWRIGHT_TEST_BASE_URL ?? '');
	if (!getTestAccount().email) throw new Error('Real-inference CI requires a provisioned test account.');
	const frames: { at: number; dir: 'in' | 'out'; type: string }[] = [];
	watchFrames(page, frames);
	watchSendConsole(page);
	const log = createSignupLogger('CHAT_OPEN_SPEED');
	const cliHome = createWorkflowCliHome('chat-open-speed');
	try {
		const apiUrl = workflowApiUrl();
		await loginWorkflowCliViaPair(page, apiUrl, cliHome, 'CHAT_OPEN_SPEED');
		const defaults = await runWorkflowCli(apiUrl, cliHome, ['settings', 'ai', 'models', 'set-defaults',
			'--simple', MODEL.cliId, '--complex', MODEL.cliId, '--most-demanding', MODEL.cliId, '--json']);
		expect(defaults.code, defaults.stderr).toBe(0);
	} finally {
		removeWorkflowCliHome(cliHome);
	}
	await page.goto(process.env.PLAYWRIGHT_TEST_BASE_URL || '/');

	// Seed the chats with real replies; the last reply is followed directly by two opens.
	const chats: { id: string; kind: 'few' | 'many' }[] = [];
	try {
		for (const chat of CHATS) chats.push({ id: await sendWithModel(page, chat.prompt, log), kind: chat.kind });
	} finally {
		writeFileSync(testInfo.outputPath('send-console.txt'), sendConsole.join('\n') || '(no matching console lines)');
		await testInfo.attach('send-console.txt', { path: testInfo.outputPath('send-console.txt'), contentType: 'text/plain' });
	}
	const opens: Open[] = [];
	opens.push(await measureOpen(page, frames, chats[0].id, 'after-reply', chats[0].kind));
	opens.push(await measureOpen(page, frames, chats[1].id, 'after-reply', chats[1].kind));
	await page.waitForTimeout(5_000); // playwright-determinism: allow (timing probe: let post-reply work finish before steady-state opens)

	// Warm pass, then the measured cached pass.
	for (const chat of chats) await measureOpen(page, frames, chat.id, 'warm', chat.kind);
	for (const chat of chats) opens.push(await measureOpen(page, frames, chat.id, 'cached', chat.kind));

	// Back online after offline (owner report 19 Dec: Try Again instead of the cached messages).
	for (const chat of chats) {
		await page.context().setOffline(true);
		await page.waitForTimeout(3_000); // playwright-determinism: allow (offline period before reconnecting)
		await page.context().setOffline(false);
		await page.waitForTimeout(1_000); // playwright-determinism: allow (reconnect starts; the open races it like a user would)
		opens.push(await measureOpen(page, frames, chat.id, 'reconnect', chat.kind));
	}

	// A second, empty browser of the same account: nothing of these chats is cached there.
	const context = await createIsolatedBrowserContext(browser, declareTestState({ auth: 'second login of the same CI account', browserStorage: 'fresh', account: 'the spec CI account',
		chat: 'the chats this spec created', notifications: 'unchanged', securityReminders: 'unchanged' }));
	try {
		const fresh = await context.newPage();
		const freshFrames: { at: number; dir: 'in' | 'out'; type: string }[] = [];
		watchFrames(fresh, freshFrames);
		await loginToTestAccount(fresh, log, createStepScreenshotter(log));
		await fresh.waitForTimeout(8_000); // playwright-determinism: allow (timing probe: let the initial sync settle)
		for (const chat of [...chats].reverse()) opens.push(await measureOpen(fresh, freshFrames, chat.id, 'fresh-device', chat.kind));
		await testInfo.attach('fresh-device-last-open', { body: await fresh.screenshot(), contentType: 'image/png' });
	} finally {
		await context.close();
	}
	await testInfo.attach('cached-last-open', { body: await page.screenshot(), contentType: 'image/png' });

	const report = { model: MODEL.providerLabel, measured_at: new Date().toISOString(), opens, table: markdown(opens) };
	await testInfo.attach('chat-open-speed.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
	await testInfo.attach('chat-open-speed.md', { body: report.table, contentType: 'text/markdown' });
	console.log('CHAT_OPEN_SPEED_REPORT ' + JSON.stringify(report));

	for (const o of opens) expect.soft(o.outcome, `${o.label}/${o.kind} shows readable text`).toBe('visible');
	for (const o of opens) expect.soft(o.has_retry, `${o.label}/${o.kind} shows no Try Again error`).toBe(false);
	if (!GATES) return;
	for (const o of opens) {
		expect.soft(o.cls_after_first_readable as number, `${o.label}/${o.kind}: no layout shift after the text is shown`).toBeLessThan(0.01);
		expect.soft(o.late_visible_slots as number, `${o.label}/${o.kind}: no embed preview pops in on screen after the text`).toBe(0);
	}
	const cached = opens.filter(o => o.label === 'cached');
	expect.soft(median(cached.map(o => o.first_readable_ms)) as number, 'cached opens show text well under 200 ms').toBeLessThan(CACHED_TEXT_BUDGET_MS);
});
