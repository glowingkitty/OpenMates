/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed questions only, no sound is played or recorded
/**
 * An ordinary typed question is answered by the model that started while the question was still being
 * checked; a question that needs a tool is left to the ordinary way (specifications/features/chats).
 * The same model writes the data of the answer's picture between the short answer and the details; nobody ever
 * sees it. Real model, isolated stack, a stand-in for the picture service. The page's request for a drawn picture is held back.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { Page, WebSocketRoute } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');
const { workflowApiUrl } = require('./helpers/workflow-cli-e2e-helpers');
const { settled } = require('./timeline/helpers/settled');
const { wantPictures, writtenPictures } = require('./helpers/written-pictures');

const root = path.resolve(__dirname, '../../../..');
const MODEL = realInferenceModel('simple');
const ORDINARY = ['How do I descale a kettle step by step?', 'Why does bread dough rise?'];
// The model leaves the picture out of about every third answer: asked only until one has it.
const MORE = ['Why is the sky blue?', 'What is the difference between weather and climate?'];
const NEEDS_A_TOOL = 'What is the weather in Hamburg right now?';

type Frame = { out: boolean; type: string; turn: string; message: string; final: boolean; text: string };

test.use({ viewport: { width: 1280, height: 900 } });

test.beforeAll(() => {
	execFileSync('python3', ['-c', `
import sys
sys.path.insert(0, "scripts")
from ci_environment import COMPOSE_PATH, compose, require_runner
from ci_real_inference_recovery_epoch import activate_real_inference_recovery
activate_real_inference_recovery("real-inference-timeline-typed-answer.spec.ts", compose_path=COMPOSE_PATH,
                                 require_runner=require_runner, compose=compose)
`], { cwd: root, env: { ...process.env, OPENMATES_CI_SOURCE_ROOT: root }, encoding: 'utf8', timeout: 90_000 });
	wantPictures(root);
});

/** Every message of the app's connection, in both directions. */
async function readFrames(page: Page): Promise<Frame[]> {
	const all: Frame[] = [];
	const note = (out: boolean, frame: string | Buffer): string => {
		let read: { type?: unknown; payload?: Record<string, unknown> };
		try {
			read = JSON.parse(frame.toString());
		} catch {
			return ''; // Heartbeats are no messages of the app.
		}
		const body = read.payload ?? {};
		all.push({
			out, type: String(read.type), turn: String(body.turn_id ?? ''), message: String(body.message_id ?? ''), final: body.is_final_chunk === true,
			text: typeof body.full_content_so_far === 'string' ? body.full_content_so_far : ''
		});
		return String(read.type);
	};
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		socket.onMessage((frame) => {
			if (note(true, frame) !== 'timeline_card_get') server.send(frame);
		});
		server.onMessage((frame) => {
			note(false, frame);
			socket.send(frame);
		});
	});
	return all;
}

/** Types one question on an empty timeline; gives back the whole answer and the server's own times. */
async function ask(page: Page, frames: Frame[], question: string): Promise<{ answer: string; message: string; marks: Record<string, number> }> {
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await settled(page, 3_000, 30_000);
	await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.type(question, { delay: 60 });
	const from = frames.length;
	await page.getByTestId('tl-send').click();
	const last = () => frames.slice(from).find((one) => !one.out && one.type === 'ai_message_update' && one.final);
	await expect.poll(() => Boolean(last()), { timeout: 120_000 }).toBe(true);
	const turn = frames.slice(from).find((one) => one.out && /^chat_turn_(admit|preflight)$/.test(one.type))?.turn;
	expect(turn, 'the question left as a saved turn').toBeTruthy();
	const response = await page.request.get(`${workflowApiUrl()}/v1/debug/turn-timeline/${encodeURIComponent(turn!)}`);
	expect(response.status()).toBe(200);
	return { answer: last()!.text, message: last()!.message, marks: ((await response.json()) as { marks: Record<string, number> }).marks };
}

// contract-test: direct surface=gui.web assertions=chats.send.early-typed-answer,chats.send.typed-answer-picture
test('an ordinary typed question is answered by the model that started during its checks', async ({ page, baseURL }, testInfo) => {
	test.setTimeout(10 * 60_000);
	requireRealInference('Timeline typed answer', baseURL);
	const frames = await readFrames(page);
	await page.goto('/');
	await loginToTestAccount(page);
	await expect.poll(async () => (await page.request.post(`${workflowApiUrl()}/v1/settings/ai-model-defaults`, {
		headers: { Origin: baseURL! },
		data: { default_ai_model_simple: MODEL.cliId, default_ai_model_complex: MODEL.cliId, default_ai_model_most_demanding: MODEL.cliId }
	})).ok(), { timeout: 60_000 }).toBe(true);

	let [early, drawn] = [0, 0];
	for (const question of [...ORDINARY, ...MORE]) {
		if (drawn && !ORDINARY.includes(question)) break;
		const { answer, message, marks } = await ask(page, frames, question);
		console.log(`[typed-answer] ${JSON.stringify({ question, length: answer.length, early: Boolean(marks.typed_answer_used) })}`);
		expect(answer.length, 'a whole answer').toBeGreaterThan(200);
		if (!marks.typed_answer_used) continue;
		early += 1;
		const picture = writtenPictures(root).get(message);
		if (picture) {
			drawn += 1;
			expect(typeof picture.template, 'the data of a drawing').toBe('string');
		}
		expect(marks.typed_answer_started).toBeLessThan(marks.worker_preprocess_done);
		expect(marks.typed_answer_used, 'shown only after the worker finished its own checks').toBeGreaterThanOrEqual(marks.worker_preprocess_done);
	}
	await testInfo.attach('answered-question', { body: await page.screenshot(), contentType: 'image/png' });
	expect(early, 'at least one answer was written while its question was checked').toBeGreaterThan(0);
	expect(drawn, 'its model wrote the data of a picture too').toBeGreaterThan(0);
	const shown = frames.filter((one) => !one.out).map((one) => one.text).join('\n');
	expect(shown, 'nobody sees the data').not.toMatch(/answer_picture|"template"/);
	expect(shown, 'nobody sees a tag of the model\'s own working').not.toMatch(/^\s*(?:\[\[\/?|<\/?)[a-z]+_[a-z_]+/m);

	const weather = await ask(page, frames, NEEDS_A_TOOL);
	expect(weather.marks.typed_answer_used, 'a question for a tool is left to the ordinary way').toBeUndefined();
	expect(weather.answer.trim()).not.toBe('');
});
