/* eslint-disable @typescript-eslint/no-require-imports */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const { getE2EDebugUrl } = require('./signup-flow-helpers');
const { openConversation, readAnswer, sendAsNewCard, writeQuestion } = require('./helpers/prod-smoke-timeline');

const PARENT_ID = 'anonymous-search-parent';
const CHILD_ID = 'anonymous-search-child';
const CODE_ID = '87993758-d1e7-4dc7-8f9b-30d53b3c38bd';
const GERMAN_TITLE = 'Proxmox-VM per Bash verwalten';
const GERMAN_SUMMARY = 'Bash-Skript zum sicheren Starten einer Proxmox-VM mit VM_NAME.';
const GERMAN_SUGGESTION = 'Wie prüfe ich den Status der Proxmox-VM?';

async function mockAnonymousAccess(page: any, usedUp = false): Promise<void> {
	const availability = {
		active: !usedUp,
		can_send_text: !usedUp,
		reason: usedUp ? 'anonymous_usage_limit' : null,
		reset_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
		cta: 'Create an account to keep using OpenMates.'
	};
	await page.route('**/v1/settings/server-status', (route: any) => route.fulfill({
		status: 200,
		contentType: 'application/json',
		body: JSON.stringify({
			is_self_hosted: false,
			payment_enabled: true,
			server_edition: 'development',
			domain: 'app.dev.openmates.org',
			ai_models_configured: true,
			anonymous_free_usage: availability
		})
	}));
	await page.route('**/v1/anonymous/free-usage/status**', (route: any) => route.fulfill({
		status: 200,
		contentType: 'application/json',
		body: JSON.stringify(availability)
	}));
}

async function mockAnonymousEmbedStream(page: any, failAfterTool = false): Promise<void> {
	await page.addInitScript((limited: boolean) => {
		const originalFetch = window.fetch.bind(window);
		window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.includes('/v1/anonymous/chat/stream')) return originalFetch(input, init);
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
			const encoder = new TextEncoder();
			const taskId = `anonymous-task-${body.client_message_id}`;
			const assistantId = 'anonymous-embed-assistant';
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const emit = (payload: Record<string, unknown>) => {
						controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
					};
					emit({ type: 'ai_task_initiated', chat_id: body.client_chat_id, user_message_id: body.client_message_id, ai_task_id: taskId, status: 'processing_started' });
					emit({
						type: 'ai_typing_started', chat_id: body.client_chat_id, message_id: assistantId,
						user_message_id: body.client_message_id, category: 'general_knowledge',
						model_name: 'test-model', provider_name: 'Test Provider', server_region: 'EU', task_id: taskId
					});
					emit({
						type: 'send_embed_data',
						payload: {
							embed_id: 'anonymous-search-parent', type: 'app_skill_use', app_id: 'web', skill_id: 'search',
							content: 'app_id: web\nskill_id: search\nquery: official OpenMates\nresult_count: 1\nembed_ref: anonymous-search\nstatus: finished',
							text_preview: 'Web search for official OpenMates', status: 'finished', embed_ids: ['anonymous-search-child']
						}
					});
					emit({
						type: 'send_embed_data',
						payload: {
							embed_id: 'anonymous-search-child', parent_embed_id: 'anonymous-search-parent',
							type: 'web-website', app_id: 'web', skill_id: 'search',
							content: 'app_id: web\nskill_id: search\ntitle: OpenMates\nurl: https://openmates.org\ndescription: OpenMates home page\nembed_ref: anonymous-source\nstatus: finished',
							text_preview: 'OpenMates home page', status: 'finished'
						}
					});
					if (limited) {
						emit({
							type: 'ai_message_chunk', chat_id: body.client_chat_id, message_id: assistantId,
							user_message_id: body.client_message_id, task_id: taskId, sequence: 1,
							is_final_chunk: false,
							full_content_so_far: 'I found the [OpenMates source](embed:anonymous-source).',
							model_name: 'test-model'
						});
					}
					emit({
						type: 'ai_message_chunk', chat_id: body.client_chat_id, message_id: assistantId,
						user_message_id: body.client_message_id, task_id: taskId, sequence: limited ? 2 : 1, is_final_chunk: true,
						full_content_so_far: limited
							? 'I found the [OpenMates source](embed:anonymous-source).\n\nCreate an account to keep using OpenMates.'
							: 'I found the [OpenMates source](embed:anonymous-source).',
						model_name: 'test-model',
						...(limited ? { rejection_reason: 'anonymous_usage_limit' } : {})
					});
					emit({ type: 'ai_task_ended', chatId: body.client_chat_id, taskId, status: limited ? 'failed' : 'completed' });
					controller.close();
				}
			});
			return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
		};
	}, failAfterTool);
}

// Shape built by backend/apps/ai/processing/anonymous_skill_embeds.py for a
// non-composite skill: one app_skill_use embed with inline results, no children.
const MATH_EMBED_ID = 'anonymous-math-calculation';
const MATH_EMBED_CONTENT =
	'app_id: math\nskill_id: calculate\nresult_count: 1\nresults[1]{expression,result,result_type,embed_ref}:\n' +
	'  12*7,"84",integer,calc-84\nstatus: finished\nembed_ref: math-calculate-anon';

async function mockAnonymousMathStream(page: any): Promise<void> {
	await page.addInitScript((fixture: { embedId: string; content: string }) => {
		const originalFetch = window.fetch.bind(window);
		window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.includes('/v1/anonymous/chat/stream')) return originalFetch(input, init);
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
			const encoder = new TextEncoder();
			const taskId = `anonymous-task-${body.client_message_id}`;
			const assistantId = 'anonymous-math-assistant';
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const emit = (payload: Record<string, unknown>) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
					emit({ type: 'ai_task_initiated', chat_id: body.client_chat_id, user_message_id: body.client_message_id, ai_task_id: taskId, status: 'processing_started' });
					emit({ type: 'ai_typing_started', chat_id: body.client_chat_id, message_id: assistantId,
						user_message_id: body.client_message_id, task_id: taskId, category: 'general_knowledge',
						model_name: 'test-model', provider_name: 'Test Provider', server_region: 'EU' });
					emit({ type: 'send_embed_data', payload: {
						embed_id: fixture.embedId, type: 'app_skill_use', app_id: 'math', skill_id: 'calculate',
						content: fixture.content, status: 'finished', embed_ids: null
					} });
					const reference = JSON.stringify({ type: 'app_skill_use', embed_id: fixture.embedId, app_id: 'math', skill_id: 'calculate' });
					emit({ type: 'ai_message_chunk', chat_id: body.client_chat_id, message_id: assistantId,
						user_message_id: body.client_message_id, task_id: taskId, sequence: 1, is_final_chunk: true,
						full_content_so_far: `\`\`\`json\n${reference}\n\`\`\`\n\n12 times 7 is 84.`, model_name: 'test-model' });
					emit({ type: 'ai_task_ended', chatId: body.client_chat_id, taskId, status: 'completed' });
					controller.close();
				}
			});
			return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
		};
	}, { embedId: MATH_EMBED_ID, content: MATH_EMBED_CONTENT });
}

async function mockGermanCodeStream(page: any, requests: Array<Record<string, unknown>>): Promise<void> {
	await page.exposeFunction('recordGermanAnonymousRequest', (body: Record<string, unknown>) => {
		requests.push(body);
		return requests.length;
	});
	await page.addInitScript((fixture: { codeId: string; title: string; summary: string; suggestion: string }) => {
		const originalFetch = window.fetch.bind(window);
		window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.includes('/v1/anonymous/chat/stream')) return originalFetch(input, init);
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
			const responseNumber = await (window as typeof window & {
				recordGermanAnonymousRequest: (body: Record<string, unknown>) => Promise<number>;
			}).recordGermanAnonymousRequest(body);
			const encoder = new TextEncoder();
			const taskId = `anonymous-task-${body.client_message_id}`;
			const assistantId = `anonymous-german-assistant-${responseNumber}`;
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const emit = (payload: Record<string, unknown>) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
					emit({ type: 'ai_task_initiated', chat_id: body.client_chat_id, user_message_id: body.client_message_id, ai_task_id: taskId, status: 'processing_started' });
					emit({ type: 'ai_typing_started', chat_id: body.client_chat_id, message_id: assistantId,
						user_message_id: body.client_message_id, task_id: taskId, category: 'software_development',
						model_name: 'test-model', provider_name: 'Test Provider', server_region: 'EU',
						title: fixture.title, icon_names: ['code'] });
					if (responseNumber === 1) emit({ type: 'send_embed_data', payload: {
						embed_id: fixture.codeId, type: 'code', app_id: 'code', skill_id: 'code',
						content: 'type: code\napp_id: code\nskill_id: code\nlanguage: bash\ncode: "echo ${VM_NAME}"\nfilename: vm-start.sh\nembed_ref: anonymous-vm-code\nstatus: finished\nline_count: 1',
						text_preview: 'vm-start.sh', status: 'finished'
					} });
					emit({ type: 'ai_message_chunk', chat_id: body.client_chat_id, message_id: assistantId,
						user_message_id: body.client_message_id, task_id: taskId, sequence: 1, is_final_chunk: true,
						full_content_so_far: responseNumber === 1
							? `Hier ist das Bash-Skript für deine Proxmox-VM:\n\n\`\`\`json\n${JSON.stringify({ type: 'code', embed_id: fixture.codeId })}\n\`\`\``
							: 'Das Skript verwendet VM_NAME als Namen der Proxmox-VM.', model_name: 'test-model' });
					emit({ type: 'ai_task_ended', chatId: body.client_chat_id, taskId, status: 'completed' });
					emit({ type: 'post_processing_completed', chat_id: body.client_chat_id, task_id: taskId,
						follow_up_request_suggestions: [fixture.suggestion], new_chat_request_suggestions: [],
						chat_summary: fixture.summary, chat_tags: [], harmful_response: 0, recommendations: [] });
					controller.close();
				}
			});
			return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
		};
	}, { codeId: CODE_ID, title: GERMAN_TITLE, summary: GERMAN_SUMMARY, suggestion: GERMAN_SUGGESTION });
}

async function storedEmbedIds(page: any): Promise<string[]> {
	return page.evaluate((ids: string[]) => new Promise<string[]>((resolve, reject) => {
		const request = indexedDB.open('chats_db');
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const db = request.result;
			const transaction = db.transaction('embeds', 'readonly');
			const requests = ids.map((id) => transaction.objectStore('embeds').get(`embed:${id}`));
			transaction.onerror = () => { db.close(); reject(transaction.error); };
			transaction.oncomplete = () => {
				const stored = requests.filter((entry) => !!entry.result?.encrypted_content)
					.map((entry) => entry.result.embed_id as string);
				db.close();
				resolve(stored);
			};
		};
	}), [PARENT_ID, CHILD_ID]);
}

async function storedAnonymousChat(page: any): Promise<Record<string, unknown> | null> {
	return page.evaluate(() => new Promise<Record<string, unknown> | null>((resolve, reject) => {
		const request = indexedDB.open('chats_db');
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const db = request.result;
			const transaction = db.transaction('chats', 'readonly');
			const chatsRequest = transaction.objectStore('chats').getAll();
			transaction.onerror = () => { db.close(); reject(transaction.error); };
			transaction.oncomplete = () => {
				const chat = (chatsRequest.result as Array<Record<string, unknown>>).find((item) => item.is_anonymous === true) ?? null;
				db.close();
				resolve(chat);
			};
		};
	}));
}

/** The ids of the messages this browser keeps for one chat. */
async function storedMessageIds(page: any, chatId: string): Promise<string[]> {
	return page.evaluate((id: string) => new Promise<string[]>((resolve, reject) => {
		const request = indexedDB.open('chats_db');
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const db = request.result;
			const store = ['saved_messages_v34', 'messages'].find((name) => db.objectStoreNames.contains(name));
			if (!store) { db.close(); reject(new Error('this browser has no store for messages')); return; }
			const transaction = db.transaction(store, 'readonly');
			const rows = transaction.objectStore(store).getAll();
			transaction.onerror = () => { db.close(); reject(transaction.error); };
			transaction.oncomplete = () => {
				db.close();
				resolve((rows.result as Array<Record<string, unknown>>).filter((row) => row.chat_id === id).map((row) => String(row.message_id)));
			};
		};
	}), chatId);
}

const cardOf = (page: any, chatId: string) => page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`);
const answersOf = (page: any) => page.getByTestId('tl-msg-assistant');

/** A visitor asks on the timeline and opens the conversation of the new card. Gives its id back. */
async function askAsVisitor(page: any, question: string): Promise<string> {
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	const id = await sendAsNewCard(page, await writeQuestion(page, question));
	await openConversation(page, id);
	return id;
}

/** The script of the answer, opened large by tapping its picture in the conversation. */
async function expectScriptOpens(page: any): Promise<void> {
	const picture = page.getByTestId('tl-chat-picture').or(page.getByTestId('tl-answer-picture')).first();
	await expect(picture).toBeVisible({ timeout: 15_000 });
	await picture.click();
	const full = page.getByTestId('tl-embed-full');
	await expect(full).toContainText('VM_NAME', { timeout: 15_000 });
	await full.getByTestId('tl-full-back').click();
	await expect(full).toHaveCount(0);
}

/** Opens the source named in the answer and closes it again. */
async function expectSourceOpens(page: any): Promise<void> {
	await answersOf(page).last().getByRole('link', { name: 'OpenMates source' }).click();
	const full = page.getByTestId('tl-embed-full');
	await expect(full).toContainText('OpenMates', { timeout: 15_000 });
	await full.getByTestId('tl-full-back').click();
	await expect(full).toHaveCount(0);
}

async function expectNoSharing(page: any): Promise<void> {
	await expect(page.getByTestId('tl-msg-share')).toHaveCount(0);
	await page.getByTestId('tl-more').click();
	await expect(page.getByTestId('tl-card-menu')).toBeVisible();
	await expect(page.getByTestId('tl-menu-share')).toHaveCount(0);
	await page.getByTestId('tl-menu-veil').click({ position: { x: 5, y: 5 } });
	await expect(page.getByTestId('tl-card-menu')).toHaveCount(0);
}

const guestKey = (page: any) => page.evaluate(() => !!sessionStorage.getItem('openmates_anonymous_chat_key'));

async function assertGuestTabCannotOpenChat(page: any, chatId: string): Promise<void> {
	await mockAnonymousAccess(page);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	await expect.poll(() => guestKey(page)).toBe(false);
	// IndexedDB belongs to the origin; the encrypted row must survive another tab's visit.
	await expect.poll(async () => (await storedAnonymousChat(page))?.chat_id).toBe(chatId);
	await expect(cardOf(page, chatId)).toHaveCount(0);
	await expect(page.getByText(GERMAN_TITLE)).toHaveCount(0);
	for (const address of [`/#chat-id=${encodeURIComponent(chatId)}`, `/?card=${encodeURIComponent(chatId)}&mode=chat`]) {
		await page.goto('about:blank');
		await page.goto(getE2EDebugUrl(address), { waitUntil: 'domcontentloaded' });
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		await page.waitForLoadState('networkidle');
		await expect(page.getByText('Schreibe ein Bash-Skript')).toHaveCount(0);
		await expect(page.getByText('Bash-Skript für deine Proxmox-VM')).toHaveCount(0);
		await expect(page.getByText(GERMAN_TITLE)).toHaveCount(0);
	}
	await expect.poll(() => guestKey(page)).toBe(false);
	await expect.poll(async () => (await storedAnonymousChat(page))?.chat_id).toBe(chatId);
}

test.describe('Anonymous child embeds', () => {
	// contract-test: direct surface=gui.web assertions=chats.persistence.client-encrypted,chats.surface.semantic-parity,billing.anonymous.local-only-content
	test('keeps German code in its tab while other tabs cannot open the encrypted chat', async ({ page }: { page: any }, testInfo: any) => {
		test.setTimeout(240_000);
		await page.setViewportSize({ width: 1440, height: 900 });
		await mockAnonymousAccess(page);
		const anonymousRequests: Array<Record<string, unknown>> = [];
		await mockGermanCodeStream(page, anonymousRequests);
		const shareRequests: string[] = [];
		page.on('request', (request: any) => {
			if (/\/v1\/(?:share\/chat|share\/short)/.test(request.url())) shareRequests.push(request.url());
		});
		await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		const chatId = await askAsVisitor(page, 'Schreibe ein Bash-Skript zum Starten einer Proxmox-VM mit VM_NAME.');

		expect(await readAnswer(page, 30_000)).toContain('Hier ist das Bash-Skript für deine Proxmox-VM');
		await expect.poll(() => storedMessageIds(page, chatId)).toContain('anonymous-german-assistant-1');
		await expectScriptOpens(page);
		await expect(page.getByTestId('tl-card-title')).toContainText(GERMAN_TITLE);
		await expect(page.getByTestId('tl-follow-up').first()).toContainText(GERMAN_SUGGESTION);
		await testInfo.attach('visitor-script.png', { body: await page.screenshot(), contentType: 'image/png' });

		await expect.poll(async () => !!(await storedAnonymousChat(page))?.encrypted_follow_up_request_suggestions).toBe(true);
		const saved = await storedAnonymousChat(page);
		expect(saved?.chat_id).toBe(chatId);
		expect(saved?.encrypted_title).toBeTruthy();
		expect(saved?.encrypted_chat_summary).toBeTruthy();
		expect(JSON.stringify(saved)).not.toContain(GERMAN_TITLE);
		expect(JSON.stringify(saved)).not.toContain(GERMAN_SUMMARY);
		expect(JSON.stringify(saved)).not.toContain(GERMAN_SUGGESTION);
		await expect.poll(() => guestKey(page)).toBe(true);

		await expectNoSharing(page);
		await page.getByTestId('tl-more').click();
		await page.getByTestId('tl-menu-report').click();
		await expect(page.getByTestId('report-issue-form')).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId('report-issue-chat-included')).toHaveCount(0);
		// An address of the share pages offers a visitor nothing to share either.
		for (const route of [`chats/${chatId}/share`, 'shared/share']) {
			await page.goto(getE2EDebugUrl(`/?view=settings&set=${encodeURIComponent(route)}`), { waitUntil: 'domcontentloaded' });
			await expect(page.getByTestId('tl-signed-out').or(page.getByTestId('tl-ready')).first()).toBeVisible({ timeout: 60_000 });
			await page.waitForLoadState('networkidle');
			for (const control of ['share-copy-link', 'share-generate-link', 'chat-settings-tab-share', 'tl-share-sheet']) {
				await expect(page.getByTestId(control), `${route}: ${control}`).toHaveCount(0);
			}
		}
		expect(shareRequests).toEqual([]);

		// Exercise generic IndexedDB startup without the session-only orphan-detection bypass.
		await page.evaluate(() => sessionStorage.removeItem('openmates_skip_orphan_detection'));
		await page.goto(getE2EDebugUrl(`/?card=${encodeURIComponent(chatId)}&mode=chat`), { waitUntil: 'domcontentloaded' });
		await expect(answersOf(page)).toHaveCount(1, { timeout: 30_000 });
		await expect(page.getByTestId('tl-card-title')).toContainText(GERMAN_TITLE);
		await expect(page.getByTestId('tl-follow-up').first()).toContainText(GERMAN_SUGGESTION);
		await expectNoSharing(page);
		await expectScriptOpens(page);

		await (await writeQuestion(page, 'Was macht die Variable VM_NAME in diesem Skript?')).click();
		await expect(answersOf(page)).toHaveCount(2, { timeout: 30_000 });
		await expect(answersOf(page).last()).toContainText('VM_NAME');
		await expect.poll(() => storedMessageIds(page, chatId)).toContain('anonymous-german-assistant-2');
		expect(anonymousRequests).toHaveLength(2);
		expect(anonymousRequests[1].current_chat_title).toBe(GERMAN_TITLE);
		expect(anonymousRequests[1].current_chat_summary).toBe(GERMAN_SUMMARY);
		const history = anonymousRequests[1].message_history as Array<{ role: string; content: string }>;
		const priorAssistant = history.find((message) => message.role === 'assistant');
		expect(priorAssistant?.content, 'The next turn needs the actual saved script, not only its JSON embed placeholder')
			.toContain('echo ${VM_NAME}');
		await expect(page.getByTestId('tl-card-title')).toContainText(GERMAN_TITLE);
		await page.getByTestId('tl-back').click();
		await expect(cardOf(page, chatId).first()).toBeVisible({ timeout: 15_000 });
		await expect(cardOf(page, chatId).first()).toContainText(GERMAN_TITLE);

		const secondTab = await page.context().newPage();
		await assertGuestTabCannotOpenChat(secondTab, chatId);
		await page.goto(getE2EDebugUrl(`/#chat-id=${encodeURIComponent(chatId)}`), { waitUntil: 'domcontentloaded' });
		await expect(answersOf(page)).toHaveCount(2, { timeout: 30_000 });
		await expect(page.getByTestId('tl-card-title')).toContainText(GERMAN_TITLE);
		await page.reload({ waitUntil: 'domcontentloaded' });
		await expect(answersOf(page)).toHaveCount(2, { timeout: 30_000 });
		await expect(answersOf(page).first()).toContainText('Proxmox-VM');
		expect(shareRequests).toEqual([]);
		await page.close();

		const freshTab = await page.context().newPage();
		await assertGuestTabCannotOpenChat(freshTab, chatId);
	});

	// contract-test: direct surface=gui.web assertions=apps.anonymous.local-results-and-promotion,billing.anonymous.local-only-content
	test('shows a single-result skill embed without children in an anonymous chat', async ({ page }: { page: any }, testInfo: any) => {
		test.setTimeout(150_000);
		await mockAnonymousAccess(page);
		await mockAnonymousMathStream(page);
		await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		const chatId = await askAsVisitor(page, 'What is 12 times 7?');

		const expectCalculation = async (): Promise<void> => {
			expect(await readAnswer(page, 30_000)).toContain('12 times 7 is 84.');
			// A used app is one line above the answer; open it to see what it found.
			const line = page.getByTestId('tl-steps-line');
			await expect(line).toHaveAttribute('aria-expanded', 'false');
			await line.click();
			await expect(line).toHaveAttribute('aria-expanded', 'true');
			const step = page.locator('[data-testid="tl-step"][data-app="math"]');
			await expect(step).toHaveCount(1);
			await expect(step).not.toHaveAttribute('data-state', /running|failed/);
			await testInfo.attach('anonymous-math-step.png', { body: await page.screenshot(), contentType: 'image/png' });
			await step.getByTestId('tl-step-open').click();
			const full = page.getByTestId('tl-embed-full');
			await expect(full).toContainText('12*7', { timeout: 15_000 });
			await expect(full).toContainText('84');
			await testInfo.attach('anonymous-math-embed.png', { body: await page.screenshot(), contentType: 'image/png' });
			await full.getByTestId('tl-full-back').click();
			await expect(full).toHaveCount(0);
		};
		await expectCalculation();
		await page.goto(getE2EDebugUrl(`/?card=${encodeURIComponent(chatId)}&mode=chat`), { waitUntil: 'domcontentloaded' });
		await expectCalculation();
	});

	// contract-test: direct surface=gui.web assertions=public-example-chats.navigation.static-public-link
	test('logged-out visitors can still share a hardcoded public example', async ({ page, context }: { page: any; context: any }) => {
		test.setTimeout(120_000);
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await mockAnonymousAccess(page);
		const shareRequests: string[] = [];
		page.on('request', (request: any) => {
			if (/\/v1\/(?:share\/chat|share\/short)/.test(request.url())) shareRequests.push(request.url());
		});
		await page.goto(getE2EDebugUrl('/#chat-id=example-gigantic-airplanes'), { waitUntil: 'domcontentloaded' });
		await expect(answersOf(page).first()).toBeVisible({ timeout: 60_000 });
		await page.getByTestId('tl-more').click();
		await page.getByTestId('tl-menu-share').click();
		await expect(page.getByTestId('tl-share-sheet')).toBeVisible();
		await page.getByTestId('tl-share-copy').click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 15_000 }).toContain('/#chat-id=example-gigantic-airplanes');
		expect(shareRequests, 'a public example needs no link of its own').toEqual([]);
	});

	// contract-test: direct surface=gui.web assertions=chats.streaming.ordered-final,chats.persistence.client-encrypted,billing.anonymous.local-only-content,billing.anonymous.hard-capped-provider-metering,message-input.privacy-context
	test('keeps completed search results when the final anonymous answer reaches its usage limit', async ({ page }: { page: any }, testInfo: any) => {
		test.setTimeout(150_000);
		await mockAnonymousAccess(page);
		await mockAnonymousEmbedStream(page, true);
		await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		const chatId = await askAsVisitor(page, 'Search official docs');

		const answer = answersOf(page).last();
		await expect(answer).toContainText('Create an account to keep using OpenMates.', { timeout: 30_000 });
		await expect(answer).toHaveAttribute('data-streaming', 'false');
		await expect(page.getByTestId('tl-chat')).not.toContainText('The AI service encountered an error');
		await expect(answer.getByRole('link', { name: 'OpenMates source' })).toBeVisible();
		await expect(page.getByTestId('tl-chat-working')).toHaveCount(0);
		await expect.poll(() => storedEmbedIds(page), { timeout: 15_000 }).toEqual([PARENT_ID, CHILD_ID]);

		// As the server answers once it has refused: this visitor has no free question left.
		await mockAnonymousAccess(page, true);
		// The free questions are used up: the next one stays in the field and leads to an account.
		const before = await storedMessageIds(page, chatId);
		await (await writeQuestion(page, 'Continue researching')).click();
		await expect(page.getByTestId('tl-needs-account')).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId('tl-needs-account')).toContainText('Sign up');
		await expect(page.getByTestId('tl-field')).toHaveText('Continue researching');
		expect(await storedMessageIds(page, chatId), 'nothing more was asked').toEqual(before);
		await testInfo.attach('visitor-limit.png', { body: await page.screenshot(), contentType: 'image/png' });

		await page.goto(getE2EDebugUrl(`/?card=${encodeURIComponent(chatId)}&mode=chat`), { waitUntil: 'domcontentloaded' });
		const reloadedAnswer = answersOf(page).last();
		await expect(reloadedAnswer).toContainText('Create an account to keep using OpenMates.', { timeout: 30_000 });
		await expect(reloadedAnswer.getByRole('link', { name: 'OpenMates source' })).toBeVisible();
		await expect.poll(() => storedEmbedIds(page), { timeout: 15_000 }).toEqual([PARENT_ID, CHILD_ID]);
	});

	// contract-test: supporting surface=gui.web assertions=chats.rendering.inline-entity-interaction
	test('says so when an older tab cannot load the full view of a result', async ({ page }: { page: any }, testInfo: any) => {
		test.setTimeout(120_000);
		await mockAnonymousAccess(page);
		await mockAnonymousEmbedStream(page);
		await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		await askAsVisitor(page, 'Search for OpenMates');
		await readAnswer(page, 30_000);
		let chunkFailures = 0;
		let blockedUrl = '';
		await page.route('**/*.js*', (route: any) => {
			if (chunkFailures > 0 || route.request().resourceType() !== 'script') return route.continue();
			chunkFailures += 1;
			blockedUrl = route.request().url();
			return route.abort();
		});
		await answersOf(page).last().getByRole('link', { name: 'OpenMates source' }).click();
		await expect(page.getByTestId('tl-embed-full').getByRole('alert'), `Blocked script: ${blockedUrl}`).toBeVisible({ timeout: 15_000 });
		await testInfo.attach('result-not-loaded.png', { body: await page.screenshot(), contentType: 'image/png' });
		expect(chunkFailures).toBeGreaterThan(0);
	});

	// contract-test: direct surface=gui.web assertions=chats.persistence.client-encrypted,chats.surface.semantic-parity
	test('stores parent and child, resolves the child ref, and reloads without an account', async ({ page }: { page: any }) => {
		test.setTimeout(150_000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousAccess(page);
		await mockAnonymousEmbedStream(page);
		await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		const chatId = await askAsVisitor(page, 'Search for OpenMates');

		await readAnswer(page, 30_000);
		await expect(answersOf(page)).toHaveCount(1);
		await expect.poll(() => storedMessageIds(page, chatId)).toContain('anonymous-embed-assistant');
		await expect.poll(() => storedEmbedIds(page), { timeout: 15_000 }).toEqual([PARENT_ID, CHILD_ID]);
		await expectSourceOpens(page);

		await page.goto(getE2EDebugUrl(`/?card=${encodeURIComponent(chatId)}&mode=chat`), { waitUntil: 'domcontentloaded' });
		await expect(answersOf(page)).toHaveCount(1, { timeout: 30_000 });
		await expect.poll(() => storedEmbedIds(page), { timeout: 15_000 }).toEqual([PARENT_ID, CHILD_ID]);
		expect(await storedMessageIds(page, chatId)).toContain('anonymous-embed-assistant');
		await expectSourceOpens(page);
	});
});
