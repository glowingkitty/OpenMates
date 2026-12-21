import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { armSelectedFrameProbe, takeSelectedFrameProbe } from './personal-devtest-web-timing';
import { focusMessageEditor } from './chat-test-helpers';

const PROMPTS = ['What is the capital of Spain?', 'Give me three tips for sleeping better.',
	'Explain in two sentences why the sky is blue.', 'Find AI events in Berlin this month.'];
const ROW_SELECTOR = '[data-testid="activity-history-wrapper"] [data-testid="chat-item-wrapper"][data-chat-id]';
const STREAM_TYPES = new Set(['ai_typing_started', 'ai_message_update', 'ai_thinking_started', 'ai_skill_execution_started']);

const median = (values: number[]) => {
	const v = values.filter(Number.isFinite).sort((a, b) => a - b);
	if (!v.length) return null;
	return v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2);
};

type Options = {
	origin: string;
	output: string;
	sends: number;
	opens: number;
	modelQuery: string;
	modelName: string;
	typeDelayMs: number;
	pauseBeforeSendMs: number;
	turnsPerChat?: number;
	login: (page: Page) => Promise<void>;
	verify?: (page: Page, turn: string | undefined, index: number) => Promise<Record<string, number>>;
};

type ProbeWindow = Window & {
	__speedAnswerAt: number | null;
	__speedClickAt: number | null;
	__openmatesSendPrepPhases?: Array<{ phase: string; ms: number }>;
	__speedSettle: {
		clickAt: number | null;
		lastChange: number | null;
		sig: string;
		changes: number;
		maxMessages: number;
		maxEmbeds: number;
		done?: boolean;
	};
};

/** Measures the composer, wire and first visible answer with either login fixture. */
export async function runWebSpeedProbe(page: Page, { origin: ORIGIN, output: OUT,
	sends: SENDS, opens: OPENS, modelQuery: MODEL_QUERY, modelName: MODEL_NAME,
	typeDelayMs: TYPE_DELAY_MS, pauseBeforeSendMs: PAUSE_BEFORE_SEND_MS, turnsPerChat = 1, login, verify }: Options) {
	const inbound: { at: number; type: string; chat_id?: string; model?: string | null; final?: boolean; hasText?: boolean }[] = [];
	const outbound: { at: number; type: string; turn?: string; inline?: string[] }[] = [];
	const anyInbound: { at: number; type: string }[] = [];
	page.on('websocket', socket => {
		socket.on('framereceived', frame => {
			try {
				const data = JSON.parse(String(frame.payload));
				if (typeof data.type === 'string' && /^[a-z_]{1,60}$/.test(data.type)) anyInbound.push({ at: Date.now(), type: data.type });
				if (!STREAM_TYPES.has(data.type)) return;
				const p = data.payload || {};
				inbound.push({ at: Date.now(), type: data.type, chat_id: p.chat_id,
					model: p.model_name || p.model || null, final: p.is_final_chunk === true,
					hasText: data.type === 'ai_message_update'
						&& typeof p.full_content_so_far === 'string' && p.full_content_so_far.trim().length > 0,
				});
			} catch { /* Binary or non-JSON frames carry no timing marker. */ }
		});
		socket.on('framesent', frame => {
			try {
				const data = JSON.parse(String(frame.payload));
				if (typeof data.type === 'string' && /^[a-z_]{1,60}$/.test(data.type)) {
					const admit = data.type === 'chat_turn_admit' ? data.payload : null;
					outbound.push({
						at: Date.now(), type: data.type, turn: admit?.turn_id,
						inline: admit ? Object.keys(admit.inline_context ?? {}) : undefined,
					});
				}
			} catch { /* Binary or non-JSON frames carry no timing marker. */ }
		});
	});

	await login(page);
	// Diagnostics only on request: console lines with the given prefixes (comma separated), with their time.
	const consolePrefixes = (process.env.WEB_SPEED_CONSOLE_PREFIXES || '').split(',').map(p => p.trim()).filter(Boolean);
	const consoleLines: string[] = [];
	if (consolePrefixes.length) {
		page.on('console', msg => {
			const text = msg.text();
			if (consolePrefixes.some(prefix => text.includes(prefix))) consoleLines.push(`${Date.now()} ${text.slice(0, 240)}`);
		});
	}

	// Reply start.
	const sends: Record<string, unknown>[] = [];
	const sampledChats = new Set<string>();
	let activeSampledChat: string | null = null;
	for (let i = 0; i < SENDS; i++) {
		const turnInChat = i % turnsPerChat;
		const group = Math.floor(i / turnsPerChat);
		const promptIndex = (turnsPerChat > 1 ? i + group : i) % PROMPTS.length;
		if (turnInChat === 0) {
			const button = page.getByTestId('new-chat-button').filter({ visible: true }).first();
			if (await button.count()) await button.click();
		}
		await focusMessageEditor(page.getByTestId('message-editor').filter({ visible: true }).first());
		const typePrompt = async () => {
			if (MODEL_QUERY) {
				await page.keyboard.insertText(`@${MODEL_QUERY}`);
				const dropdown = page.getByTestId('mention-dropdown');
				// Pick the exact model: the first result can be a sibling (e.g. an older version).
				const result = dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL_NAME || MODEL_QUERY }).first();
				await result.waitFor({ state: 'visible', timeout: 10000 });
				await result.click();
				await dropdown.waitFor({ state: 'hidden', timeout: 5000 });
				await page.keyboard.insertText(' ');
			}
			if (TYPE_DELAY_MS > 0) await page.keyboard.type(PROMPTS[promptIndex], { delay: TYPE_DELAY_MS });
			else await page.keyboard.insertText(PROMPTS[promptIndex]);
		};
		await typePrompt();
		// The new-chat reset can still clear the picked model; the composer label must name it before Send.
		for (let attempt = 0; MODEL_NAME && attempt < 3; attempt++) {
			const label = page.getByTestId('composer-model-selector-label').filter({ visible: true }).first();
			const ok = await label.filter({ hasText: MODEL_NAME }).waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
			if (ok) break;
			if (attempt === 2) throw new Error(`Composer did not keep the model ${MODEL_NAME}`);
			await page.keyboard.press('ControlOrMeta+A');
			await page.keyboard.press('Backspace');
			await typePrompt();
		}
		// playwright-determinism: allow (the measured human pause before Send, not a wait for state)
		if (PAUSE_BEFORE_SEND_MS > 0) await page.waitForTimeout(PAUSE_BEFORE_SEND_MS);
		const send = page.getByTestId('composer-send-button').filter({ visible: true }).first();
		await send.waitFor({ state: 'visible', timeout: 15000 });
		const before = await page.evaluate(() => new Set([...document.querySelectorAll('[data-testid="message-assistant"]')]
			.map(e => e.closest('[data-message-id]')?.getAttribute('data-message-id'))).size);
		const inboundFrom = inbound.length, outboundFrom = outbound.length;
		await page.evaluate(() => {
			const w = window as ProbeWindow;
			w.__speedAnswerAt = null; w.__speedClickAt = null;
			w.__openmatesSendPrepPhases = [];
			performance.clearResourceTimings(); performance.setResourceTimingBufferSize(2000);
			try { window.sessionStorage.setItem('openmates:send-prep-timing', '1'); } catch { /* Storage blocked: no phase trace. */ }
			const known = new Set([...document.querySelectorAll('[data-testid="message-assistant"]')]
				.map(e => e.closest('[data-message-id]')?.getAttribute('data-message-id')).filter(Boolean));
			document.addEventListener('click', e => {
				if ((e.target as Element).closest('[data-testid="composer-send-button"]')) w.__speedClickAt = Date.now();
			}, { capture: true, once: true });
			const tick = () => {
				if (w.__speedAnswerAt) return;
				for (const a of document.querySelectorAll('[data-testid="message-assistant"]')) {
					const id = a.closest('[data-message-id]')?.getAttribute('data-message-id');
					if (!id || known.has(id)) continue;
					const body = a.querySelector('[data-testid="message-content"]');
					if (!body || body.closest('[data-testid="assistant-activity-group"], [data-testid="thinking-section"]')) continue;
					const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
					for (let n = walker.nextNode(); n; n = walker.nextNode()) {
						const el = n.parentElement;
						if (!n.textContent?.trim() || !el?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
						if (Number(getComputedStyle(el).opacity) < 0.5) continue;
						w.__speedAnswerAt = Date.now(); return;
					}
				}
				requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		await send.click();
		// A memory permission prompt pauses the reply for the user's choice: answer
		// "continue without" and keep the sample out of the medians.
		let permissionPrompt = false;
		const answerDeadline = Date.now() + 120000;
		while (!(await page.evaluate(() => (window as ProbeWindow).__speedAnswerAt))) {
			if (Date.now() > answerDeadline) throw new Error('No visible answer within 120 s');
			const reject = page.getByTestId('app-settings-memories-permission-dialog').getByTestId('btn-reject');
			if (await reject.isVisible()) { permissionPrompt = true; await reject.click(); }
			const privacy = page.getByTestId('pii-warning-banner');
			if (verify && await privacy.isVisible() && !outbound.slice(outboundFrom).some(e => e.turn)) {
				permissionPrompt = true;
				await send.click();
			}
			await page.waitForTimeout(100); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
		}
		await page.waitForFunction((n: number) => document.querySelectorAll('[data-testid="message-assistant"]').length > n - 1, before);
		const deadline = Date.now() + 120000;
		while (Date.now() < deadline && !inbound.slice(inboundFrom).some(e => e.type === 'ai_message_update' && e.final)) await page.waitForTimeout(100); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
		const marks = await page.evaluate(() => ({ click: (window as ProbeWindow).__speedClickAt, answer: (window as ProbeWindow).__speedAnswerAt }));
		const { click, answer } = marks;
		if (click === null || answer === null) throw new Error('Send or first-word timing mark is missing');
		if (turnsPerChat > 1) {
			const chat = await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id');
			if (!chat || (turnInChat === 0 ? sampledChats.has(chat) : chat !== activeSampledChat)) {
				throw new Error(`Sample ${i + 1} finished in an unexpected chat`);
			}
			sampledChats.add(chat);
			activeSampledChat = chat;
		}
		const mine = inbound.slice(inboundFrom);
		// Client send-preparation phases (opt-in recorder) and every frame type in the first 8 s,
		// so the browser's share of the critical path is visible per sample.
		const prep = await page.evaluate(() => ((window as ProbeWindow).__openmatesSendPrepPhases ?? [])
			.map((p: { phase: string; ms: number }) => ({ phase: p.phase, at: Math.round(performance.timeOrigin + p.ms) })));
		const net = await page.evaluate(() => performance.getEntriesByType('resource')
			.filter(e => /\/v1\/(projects|chats|settings|users)/.test(e.name) || e.duration > 300)
			.map(e => ({ name: new URL(e.name).pathname, start: Math.round(performance.timeOrigin + e.startTime),
				end: Math.round(performance.timeOrigin + e.responseEnd), ttfb: Math.round((e as PerformanceResourceTiming).responseStart - e.startTime),
				bytes: (e as PerformanceResourceTiming).transferSize })));
		// Rust draft saves (start and the core's own timing detail): a save still running at Send holds the send.
		const draftSaves = await page.evaluate(() => performance.getEntriesByName('openmates:rust:draft-timing')
			.map(e => ({ at: Math.round(performance.timeOrigin + e.startTime), detail: JSON.stringify((e as PerformanceMark).detail ?? {}).slice(0, 200) })));
		const within = (t: number) => t >= click && t - click < 8000;
		const trace = [
			...prep.filter((p: { at: number }) => within(p.at)).map((p: { phase: string; at: number }) => ['prep:' + p.phase, p.at - click]),
			...outbound.filter(e => within(e.at)).map(e => ['out:' + e.type, e.at - click]),
			...anyInbound.filter(e => within(e.at)).map(e => ['in:' + e.type, e.at - click]),
			...draftSaves.filter(e => Math.abs(e.at - click) < 8000).map(e => ['draft-save:' + e.detail, e.at - click]),
			...net.filter(e => within(e.start)).flatMap(e => [
				[`net:${e.name} start`, e.start - click],
				[`net:${e.name} end ttfb=${e.ttfb} bytes=${e.bytes}`, e.end - click]]),
		].sort((a, b) => (a[1] as number) - (b[1] as number));
		const firstOut = outbound.slice(outboundFrom).find(e => e.at >= click);
		const at = (type: string, final = false) => mine.find(e => e.type === type && (!final || e.final))?.at;
		const firstTextFrame = mine.find(e => e.hasText)?.at;
		const rel = (t?: number) => t === undefined ? null : t - click;
		const admit = outbound.slice(outboundFrom).find(e => e.type === 'chat_turn_admit' && e.at >= click);
		const server = verify ? await verify(page, admit?.turn, i) : undefined;
		sends.push({
			prompt: promptIndex,
			turn_in_chat: turnInChat,
			permission_prompt: permissionPrompt,
			model: mine.find(e => e.model)?.model ?? null,
			first_outbound_type: firstOut?.type ?? null,
			click_to_first_outbound_ms: rel(firstOut?.at),
			click_to_admission_ms: rel(admit?.at),
			click_to_typing_started_ms: rel(at('ai_typing_started')),
			click_to_first_chunk_frame_ms: rel(at('ai_message_update')),
			click_to_first_nonempty_chunk_ms: rel(firstTextFrame),
			click_to_first_visible_word_ms: rel(answer),
			first_nonempty_chunk_to_visible_word_ms: firstTextFrame === undefined ? null : answer - firstTextFrame,
			click_to_final_chunk_ms: rel(at('ai_message_update', true)),
			inline_phases: admit?.inline ?? [],
			server,
			trace,
		});
		await page.waitForTimeout(3000); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
	}

	// Chat open in the same signed-in session (a reload signs a session without
	// "stay signed in" out): open existing chats from the sidebar.
	const opens: Record<string, unknown>[] = [];
	const sidebar = page.getByTestId('activity-history-wrapper');
	if (OPENS > 0) {
		await page.getByTestId('message-editor').waitFor({ state: 'visible', timeout: 45000 });
		if (!(await sidebar.isVisible())) await page.getByTestId('sidebar-toggle').click();
		await page.locator(ROW_SELECTOR).first().waitFor({ state: 'visible', timeout: 45000 });
		await page.waitForTimeout(8000); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
	}
	const picked = new Set<string>();
	for (let i = 0; i < OPENS; i++) {
		if (!(await sidebar.isVisible())) await page.getByTestId('sidebar-toggle').click();
		const current = await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id');
		const chatId: string | null = await page.evaluate(({ sel, skip }: { sel: string; skip: string[] }) =>
			[...document.querySelectorAll<HTMLElement>(sel)].filter(r => r.getClientRects().length)
				.map(r => r.dataset.chatId).find(id => !!id && !skip.includes(id)) ?? null,
		{ sel: ROW_SELECTOR, skip: [...picked, current ?? ''] });
		if (!chatId) break;
		picked.add(chatId);
		await page.evaluate(armSelectedFrameProbe, { rowSelector: ROW_SELECTOR, chatId, timeoutMs: 15000 });
		await page.evaluate(() => {
			const w = window as ProbeWindow;
			w.__speedSettle = { clickAt: null as number | null, lastChange: null as number | null, sig: '', changes: 0, maxMessages: 0, maxEmbeds: 0 };
			document.addEventListener('click', () => { w.__speedSettle.clickAt = performance.now(); }, { capture: true, once: true });
			const tick = () => {
				const s = w.__speedSettle;
				if (s.clickAt !== null) {
					const history = document.querySelector('[data-testid="chat-history-content"]');
					const messages = history?.querySelectorAll('[data-message-id]').length ?? 0;
					const embeds = history?.querySelectorAll('[data-embed-id]').length ?? 0;
					const sig = messages + ':' + embeds + ':' + Math.round(history?.getBoundingClientRect().height ?? 0);
					if (sig !== s.sig) { s.sig = sig; s.lastChange = performance.now(); s.changes++; }
					s.maxMessages = Math.max(s.maxMessages, messages); s.maxEmbeds = Math.max(s.maxEmbeds, embeds);
				}
				if (!s.done) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		await page.locator(ROW_SELECTOR + '[data-chat-id="' + chatId + '"]').click();
		const first = await page.evaluate(takeSelectedFrameProbe);
		await page.waitForFunction(() => {
			const s = (window as ProbeWindow).__speedSettle;
			return s.lastChange !== null && performance.now() - s.lastChange > 1000;
		}, null, { timeout: 30000 }).catch(() => null);
		const settle = await page.evaluate(() => {
			const s = (window as ProbeWindow).__speedSettle; s.done = true;
			return { settled_ms: s.lastChange !== null && s.clickAt !== null ? Math.round(s.lastChange - s.clickAt) : null,
				dom_changes: s.changes, messages: s.maxMessages, embeds: s.maxEmbeds };
		});
		opens.push({ click_to_first_readable_ms: first.click_to_readable_frame_ms, outcome: first.outcome,
			click_to_history_settled_ms: settle.settled_ms, dom_changes_after_click: settle.dom_changes,
			messages_rendered: settle.messages, embeds_rendered: settle.embeds });
		await page.waitForTimeout(1500); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
	}

	const timed = sends.filter(s => !s.permission_prompt);
	const report = {
		origin: ORIGIN, measured_at: new Date().toISOString(), sends, opens,
		...(consolePrefixes.length ? { console_lines: consoleLines } : {}),
		medians: {
			click_to_first_outbound_ms: median(timed.map(s => s.click_to_first_outbound_ms as number)),
			click_to_admission_ms: median(timed.map(s => s.click_to_admission_ms as number)),
			click_to_typing_started_ms: median(timed.map(s => s.click_to_typing_started_ms as number)),
			click_to_first_chunk_frame_ms: median(timed.map(s => s.click_to_first_chunk_frame_ms as number)),
			first_nonempty_chunk_to_visible_word_ms: median(timed.map(s => s.first_nonempty_chunk_to_visible_word_ms as number)),
			click_to_first_visible_word_ms: median(timed.map(s => s.click_to_first_visible_word_ms as number)),
			click_to_final_chunk_ms: median(timed.map(s => s.click_to_final_chunk_ms as number)),
			open_click_to_first_readable_ms: median(opens.map(o => o.click_to_first_readable_ms as number)),
			open_click_to_history_settled_ms: median(opens.map(o => o.click_to_history_settled_ms as number)),
		},
	};
	mkdirSync(dirname(OUT), { recursive: true });
	writeFileSync(OUT, JSON.stringify(report, null, 2));
	console.log('WEB_SPEED_REPORT ' + JSON.stringify({ model: MODEL_NAME, sends: sends.length, medians: report.medians }));
	return report;
}
