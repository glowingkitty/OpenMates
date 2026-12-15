/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=visual_smoke_not_needed (CLI contract; native login is recorded in a real terminal)
/**
 * Native Rust CLI, real stack and real inference: a Project turn carries its context inside
 * `chat_turn_admit` (capability `chat_turn_admit_inline_context_v1`).
 *
 * Turn 1 (`chats new --project P`) creates the chat's Project focus. Turn 2 (`chats send --chat C
 * --project P`) finds an activation for the same project and focus, so the core attaches
 * `inline_context` to the admit and never sends a separate `chat_turn_context_ready`.
 * The dev-only turn timeline (GET /v1/debug/turn-timeline/{turn_id}, owner session auth, turn id =
 * user message id) proves it: turn 2 has `api_inline_context_stored` and neither
 * `api_context_routing_socket` nor `api_context_details_socket`; turn 1 has no
 * `api_inline_context_stored`.
 */
export {};
import type { TestInfo } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { finishDifferential, setupDifferential } = require('./helpers/cli-native-differential');
const { findMessages, parseJson, pickString } = require('./helpers/cli-native-fixtures');
const { naturalProjectName } = require('./helpers/project-names');

const { email, password, otpKey } = getTestAccount();
const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const PROMPT = '@Claude-Haiku-5.5 Reply with the single word OK.';
const INLINE_MARK = 'api_inline_context_stored';
const SOCKET_MARKS = ['api_context_routing_socket', 'api_context_details_socket'];

test.describe('CLI native: Project context inside chat_turn_admit', () => {
	skipWithoutCredentials(test, email, password, otpKey);

	// contract-test: supporting surface=cli assertions=projects.agentic.warm-edit-pipeline
	test('second Project turn carries its context inline and sends no separate context frames', async ({ page }: { page: any }, testInfo: TestInfo) => {
		test.setTimeout(900_000);
		requireRealInference('CLI inline Project context', BASE_URL);
		process.env.OPENMATES_TEST_SEND_PHASE_DIAGNOSTIC = '1';
		const diff = await setupDifferential(page, testInfo, 'project-inline-context');
		const run = async (args: string[], timeoutMs?: number) => {
			const result = await diff.native(args, timeoutMs);
			expect(result.code, `${args.slice(0, 3).join(' ')}\nstderr: ${result.stderr}\nstdout: ${String(result.stdout).slice(-800)}`).toBe(0);
			return { result, json: parseJson(result) };
		};
		/** Marks of one turn (name to epoch ms); the writes are asynchronous, so poll until non-empty. */
		const timeline = async (turnId: string): Promise<Record<string, number>> => {
			const url = `${diff.apiUrl}/v1/debug/turn-timeline/${turnId}`;
			let marks: Record<string, number> = {};
			await expect.poll(async () => {
				const response = await page.request.get(url);
				if (response.status() === 200) marks = (await response.json()).marks ?? {};
				return response.status();
			}, { timeout: 30_000, intervals: [1_500], message: `turn timeline for ${turnId} stayed unavailable` }).toBe(200);
			return marks;
		};
		/** The turn's user message id: the send JSON when it names one, else the last user message of `chats show`. */
		const userMessageId = async (sendJson: any, chatId: string): Promise<string> => {
			const direct = pickString(sendJson, ['userMessageId', 'user_message_id']);
			if (direct) return direct;
			const shown = await run(['chats', 'show', chatId, '--personal', '--json']);
			const users = findMessages(shown.result).filter((message: { role: string }) => message.role === 'user');
			return users.length ? users[users.length - 1].id : '';
		};
		let projectId = '';
		let chatId = '';
		try {
			const created = await run(['projects', 'create', naturalProjectName('Garden planning'), '--write-policy', 'apply_and_show', '--personal', '--json']);
			projectId = pickString(created.json, ['project_id', 'projectId', 'id']);
			expect(projectId).toMatch(/^[0-9a-f-]{36}$/i);
			await run(['projects', 'settings', projectId, '--focus-activation', 'immediate', '--json']);

			// Turn 1 creates the chat and the Project focus (full context frames are expected here).
			const first = await run(['chats', 'new', PROMPT, '--project', projectId, '--personal', '--auto-approve', '--response-timeout-seconds', '240', '--json'], 420_000);
			chatId = pickString(first.json, ['chatId', 'chat_id']);
			expect(chatId).toMatch(/^[0-9a-f-]{36}$/);
			expect(first.json.status).toBe('completed');

			// Turn 2: same chat, same Project, focus already active, so the context rides inside the admit.
			const second = await run(['chats', 'send', '--chat', chatId, PROMPT, '--project', projectId, '--personal', '--auto-approve', '--response-timeout-seconds', '240', '--json'], 420_000);
			expect(second.json.status, 'second Project turn completes with an assistant reply').toBe('completed');
			expect(JSON.stringify(second.json).length).toBeGreaterThan(2);

			const firstId = await userMessageId(first.json, chatId);
			const secondId = await userMessageId(second.json, chatId);
			expect(firstId).toMatch(/^[0-9a-f-]{36}$/i);
			expect(secondId).toMatch(/^[0-9a-f-]{36}$/i);
			expect(secondId).not.toBe(firstId);

			const secondMarks = await timeline(secondId);
			const firstMarks = await timeline(firstId);
			await testInfo.attach('turn-timelines', { body: JSON.stringify({ first: Object.keys(firstMarks), second: Object.keys(secondMarks) }, null, 2), contentType: 'application/json' });
			expect(Object.keys(secondMarks), 'second turn stored inline context').toContain(INLINE_MARK);
			expect(Object.keys(firstMarks), 'first turn has no inline context').not.toContain(INLINE_MARK);
			for (const mark of SOCKET_MARKS) {
				expect(Object.keys(secondMarks), `second turn sent no separate context frame (${mark})`).not.toContain(mark);
			}
		} finally {
			if (chatId) await diff.native(['chats', 'delete', chatId, '--yes', '--personal']).catch(() => undefined);
			if (projectId) await diff.native(['projects', 'delete', projectId, '--confirm', projectId, '--json']).catch(() => undefined);
			await finishDifferential(diff);
		}
	});
});
