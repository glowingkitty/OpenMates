/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test helpers. */
// contract-test-file: tooling
// proof-audio: not_required reason=text chat timing only, no audio is played or recorded
/**
 * Signed-in web speed probe for a deployed app (dev or production): how long a
 * reply takes to start and how long opening an existing chat takes, as the
 * user sees it. Owner-approved runs only (TASK-9482); it never runs in the
 * default suite. Credentials come from the environment and never enter the
 * report; the report holds timings, model names and counts only.
 *
 * Reply start per sample (new chat each): click Send -> first outbound frame ->
 * ai_typing_started -> first ai_message_update frame (first token reached the
 * browser) -> first visible answer word -> final chunk.
 * Chat open per sample (cached launch, then click an existing chat in the
 * sidebar): click -> first readable message -> history settled (message count,
 * embed previews and height unchanged for one second; later changes count as
 * pop-in).
 */
import { armSelectedFrameProbe, takeSelectedFrameProbe } from './helpers/personal-devtest-web-timing';
import { focusMessageEditor } from './helpers/chat-test-helpers';

const { test } = require('@playwright/test');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ORIGIN = process.env.WEB_SPEED_ORIGIN || '';
const SENDS = Number(process.env.WEB_SPEED_SENDS || '6');
const OPENS = Number(process.env.WEB_SPEED_OPENS || '8');
const OUT = process.env.WEB_SPEED_OUTPUT || 'test-results/web-speed-probe.json';
// Typed mode: type each prompt key by key and pause before Send, like a person,
// so the typing-time privacy scan can finish. Default: paste and click at once.
const TYPE_DELAY_MS = Number(process.env.WEB_SPEED_TYPE_DELAY_MS || '0');
const PAUSE_BEFORE_SEND_MS = Number(process.env.WEB_SPEED_PAUSE_BEFORE_SEND_MS || '0');
// Optional main model per message, picked with the composer's @-mention (e.g. claude-haiku-5-5 /
// "Claude Haiku 5.5"); no account setting changes. Empty: the automatic model choice.
const MODEL_QUERY = process.env.WEB_SPEED_MODEL_QUERY || '';
const MODEL_NAME = process.env.WEB_SPEED_MODEL_NAME || '';
const PROMPTS = ['What is the capital of Spain?', 'Give me three tips for sleeping better.',
	'Explain in two sentences why the sky is blue.', 'Find AI events in Berlin this month.'];
const ROW_SELECTOR = '[data-testid="activity-history-wrapper"] [data-testid="chat-item-wrapper"][data-chat-id]';
const STREAM_TYPES = new Set(['ai_typing_started', 'ai_message_update', 'ai_thinking_started', 'ai_skill_execution_started']);

test.use({ serviceWorkers: 'allow', viewport: { width: 1680, height: 1000 } });

function totp(secret: string): string {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	let bits = ''; const bytes: number[] = [];
	for (const c of secret.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
		bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
		while (bits.length >= 8) { bytes.push(parseInt(bits.slice(0, 8), 2)); bits = bits.slice(8); }
	}
	const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
	const digest = crypto.createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
	const offset = digest[19] & 15;
	return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

const median = (values: number[]) => {
	const v = values.filter(Number.isFinite).sort((a, b) => a - b);
	if (!v.length) return null;
	return v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2);
};

test('web speed probe: reply start and chat open', async ({ page }: { page: any }) => {
	test.skip(process.env.WEB_SPEED_PROBE !== '1', 'Owner-approved speed probe only');
	test.setTimeout(30 * 60 * 1000);
	if (!/^https:\/\/[a-z0-9.-]+$/.test(ORIGIN)) throw new Error('WEB_SPEED_ORIGIN must be an https origin');
	// Dev runs use the leased Personal DevTest account; production runs a labelled throwaway account.
	const email = process.env.WEB_SPEED_EMAIL || process.env.OPENMATES_TEST_ACCOUNT_EMAIL;
	const password = process.env.WEB_SPEED_PASSWORD || process.env.OPENMATES_TEST_ACCOUNT_PASSWORD;
	const otpKey = process.env.WEB_SPEED_OTP_KEY || process.env.OPENMATES_TEST_ACCOUNT_OTP_KEY;
	if (!email || !password) throw new Error('Speed probe credentials missing');

	const inbound: { at: number; type: string; chat_id?: string; model?: string | null; final?: boolean }[] = [];
	const outbound: { at: number; type: string }[] = [];
	const anyInbound: { at: number; type: string }[] = [];
	page.on('websocket', (socket: any) => {
		socket.on('framereceived', (frame: any) => {
			try {
				const data = JSON.parse(String(frame.payload));
				if (typeof data.type === 'string' && /^[a-z_]{1,60}$/.test(data.type)) anyInbound.push({ at: Date.now(), type: data.type });
				if (!STREAM_TYPES.has(data.type)) return;
				const p = data.payload || {};
				inbound.push({ at: Date.now(), type: data.type, chat_id: p.chat_id,
					model: p.model_name || p.model || null, final: p.is_final_chunk === true });
			} catch { /* Binary or non-JSON frames carry no timing marker. */ }
		});
		socket.on('framesent', (frame: any) => {
			try {
				const data = JSON.parse(String(frame.payload));
				if (typeof data.type === 'string' && /^[a-z_]{1,60}$/.test(data.type)) outbound.push({ at: Date.now(), type: data.type });
			} catch { /* Binary or non-JSON frames carry no timing marker. */ }
		});
	});

	// Login.
	await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
	await page.getByTestId('header-login-signup-btn').click();
	await page.getByTestId('tab-login').click();
	await page.getByTestId('login-email-input').fill(email);
	await page.getByTestId('login-continue-button').click();
	await page.getByTestId('login-password-input').fill(password);
	await page.getByTestId('login-submit-button').click();
	const otp = page.getByTestId('login-otp-input');
	const auth = page.locator('[data-authenticated="true"]');
	await Promise.race([otp.waitFor({ state: 'visible', timeout: 45000 }), auth.first().waitFor({ state: 'visible', timeout: 45000 })]);
	if (await otp.isVisible()) {
		if (!otpKey) throw new Error('Speed probe OTP key missing');
		await otp.fill(totp(otpKey));
		if (await page.getByTestId('login-submit-button').isVisible()) await page.getByTestId('login-submit-button').click();
	}
	await auth.first().waitFor({ state: 'visible', timeout: 45000 });
	await page.getByTestId('message-editor').waitFor({ state: 'visible', timeout: 45000 });
	await page.waitForTimeout(15000); // Let the initial sync settle so sends measure the steady state. // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)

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
	for (let i = 0; i < SENDS; i++) {
		const button = page.getByTestId('new-chat-button').filter({ visible: true }).first();
		if (await button.count()) await button.click();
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
			if (TYPE_DELAY_MS > 0) await page.keyboard.type(PROMPTS[i % PROMPTS.length], { delay: TYPE_DELAY_MS });
			else await page.keyboard.insertText(PROMPTS[i % PROMPTS.length]);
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
			const w = window as any;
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
		while (!(await page.evaluate(() => (window as any).__speedAnswerAt))) {
			if (Date.now() > answerDeadline) throw new Error('No visible answer within 120 s');
			const reject = page.getByTestId('app-settings-memories-permission-dialog').getByTestId('btn-reject');
			if (await reject.isVisible()) { permissionPrompt = true; await reject.click(); }
			await page.waitForTimeout(100); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
		}
		await page.waitForFunction((n: number) => document.querySelectorAll('[data-testid="message-assistant"]').length > n - 1, before);
		const deadline = Date.now() + 120000;
		while (Date.now() < deadline && !inbound.slice(inboundFrom).some(e => e.type === 'ai_message_update' && e.final)) await page.waitForTimeout(100); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
		const marks = await page.evaluate(() => ({ click: (window as any).__speedClickAt, answer: (window as any).__speedAnswerAt }));
		const mine = inbound.slice(inboundFrom);
		// Client send-preparation phases (opt-in recorder) and every frame type in the first 8 s,
		// so the browser's share of the critical path is visible per sample.
		const prep = await page.evaluate(() => ((window as any).__openmatesSendPrepPhases ?? [])
			.map((p: { phase: string; ms: number }) => ({ phase: p.phase, at: Math.round(performance.timeOrigin + p.ms) })));
		const net = await page.evaluate(() => performance.getEntriesByType('resource')
			.filter(e => /\/v1\/(projects|chats|settings|users)/.test(e.name) || e.duration > 300)
			.map(e => ({ name: new URL(e.name).pathname, start: Math.round(performance.timeOrigin + e.startTime),
				end: Math.round(performance.timeOrigin + e.responseEnd), ttfb: Math.round((e as PerformanceResourceTiming).responseStart - e.startTime),
				bytes: (e as PerformanceResourceTiming).transferSize })));
		// Rust draft saves (start and the core's own timing detail): a save still running at Send holds the send.
		const draftSaves = await page.evaluate(() => performance.getEntriesByName('openmates:rust:draft-timing')
			.map(e => ({ at: Math.round(performance.timeOrigin + e.startTime), detail: JSON.stringify((e as PerformanceMark).detail ?? {}).slice(0, 200) })));
		const within = (t: number) => t >= marks.click && t - marks.click < 8000;
		const trace = [
			...prep.filter((p: { at: number }) => within(p.at)).map((p: { phase: string; at: number }) => ['prep:' + p.phase, p.at - marks.click]),
			...outbound.filter(e => within(e.at)).map(e => ['out:' + e.type, e.at - marks.click]),
			...anyInbound.filter(e => within(e.at)).map(e => ['in:' + e.type, e.at - marks.click]),
			...draftSaves.filter(e => Math.abs(e.at - marks.click) < 8000).map(e => ['draft-save:' + e.detail, e.at - marks.click]),
			...net.filter(e => within(e.start)).flatMap(e => [
				[`net:${e.name} start`, e.start - marks.click],
				[`net:${e.name} end ttfb=${e.ttfb} bytes=${e.bytes}`, e.end - marks.click]]),
		].sort((a, b) => (a[1] as number) - (b[1] as number));
		const firstOut = outbound.slice(outboundFrom).find(e => e.at >= marks.click);
		const at = (type: string, final = false) => mine.find(e => e.type === type && (!final || e.final))?.at;
		const rel = (t?: number) => (t && marks.click ? t - marks.click : null);
		sends.push({
			prompt: i % PROMPTS.length,
			permission_prompt: permissionPrompt,
			model: mine.find(e => e.model)?.model ?? null,
			first_outbound_type: firstOut?.type ?? null,
			click_to_first_outbound_ms: rel(firstOut?.at),
			click_to_typing_started_ms: rel(at('ai_typing_started')),
			click_to_first_chunk_frame_ms: rel(at('ai_message_update')),
			click_to_first_visible_word_ms: rel(marks.answer),
			click_to_final_chunk_ms: rel(at('ai_message_update', true)),
			trace,
		});
		await page.waitForTimeout(3000); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
	}

	// Chat open in the same signed-in session (a reload signs a session without
	// "stay signed in" out): open existing chats from the sidebar.
	const sidebar = page.getByTestId('activity-history-wrapper');
	await page.getByTestId('message-editor').waitFor({ state: 'visible', timeout: 45000 });
	if (!(await sidebar.isVisible())) await page.getByTestId('sidebar-toggle').click();
	await page.locator(ROW_SELECTOR).first().waitFor({ state: 'visible', timeout: 45000 });
	await page.waitForTimeout(8000); // playwright-determinism: allow (timing probe: fixed settle/poll between measured samples)
	const opens: Record<string, unknown>[] = [];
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
			const w = window as any;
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
			const s = (window as any).__speedSettle;
			return s.lastChange !== null && performance.now() - s.lastChange > 1000;
		}, null, { timeout: 30000 }).catch(() => null);
		const settle = await page.evaluate(() => {
			const s = (window as any).__speedSettle; s.done = true;
			return { settled_ms: s.lastChange !== null ? Math.round(s.lastChange - s.clickAt) : null,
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
			click_to_typing_started_ms: median(timed.map(s => s.click_to_typing_started_ms as number)),
			click_to_first_chunk_frame_ms: median(timed.map(s => s.click_to_first_chunk_frame_ms as number)),
			click_to_first_visible_word_ms: median(timed.map(s => s.click_to_first_visible_word_ms as number)),
			click_to_final_chunk_ms: median(timed.map(s => s.click_to_final_chunk_ms as number)),
			open_click_to_first_readable_ms: median(opens.map(o => o.click_to_first_readable_ms as number)),
			open_click_to_history_settled_ms: median(opens.map(o => o.click_to_history_settled_ms as number)),
		},
	};
	fs.mkdirSync(require('node:path').dirname(OUT), { recursive: true });
	fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
	console.log('WEB_SPEED_REPORT ' + JSON.stringify(report));
});
