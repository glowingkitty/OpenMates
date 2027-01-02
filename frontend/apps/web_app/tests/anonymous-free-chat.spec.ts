/* eslint-disable @typescript-eslint/no-require-imports */
export {};

/**
 * Anonymous free chat web contract tests.
 *
 * These specs run against app.dev.openmates.org through scripts/run_tests.py.
 * They cover the web-only browser behavior for anonymous free usage before the
 * broader backend anonymous streaming path is fully enabled.
 */

const { test, expect } = require('./helpers/cookie-audit');
const { getE2EDebugUrl, assertNoMissingTranslations } = require('./signup-flow-helpers');

const LONG_ANONYMOUS_CHAT_SUMMARY =
	'Anonymous streaming lifecycle completed with a deliberately long generated summary that should wrap across many visual lines when the chat header does not clamp it. This extra context protects the header layout from regressions by forcing overflow on narrow mobile widths. The visible summary must stay concise even when post-processing returns a verbose description.';

function anonymousActiveServerStatusBody() {
	return {
		is_self_hosted: false,
		payment_enabled: true,
		server_edition: 'development',
		domain: 'app.dev.openmates.org',
		ai_models_configured: true,
		anonymous_free_usage: {
			active: true,
			can_send_text: true,
			reason: null,
			reset_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
			cta: 'Create an account to keep using OpenMates.'
		}
	};
}

async function mockAnonymousActiveServerStatus(page: any) {
	await page.route('**/v1/settings/server-status', async (route: any) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(anonymousActiveServerStatusBody())
		});
	});
	await page.route('**/v1/anonymous/free-usage/status**', async (route: any) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				active: true,
				can_send_text: true,
				reason: null,
				reset_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
				cta: 'Create an account to keep using OpenMates.'
			})
		});
	});
}

async function mockAnonymousExhaustedServerStatus(page: any) {
	await page.route('**/v1/settings/server-status', async (route: any) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				...anonymousActiveServerStatusBody(),
				anonymous_free_usage: {
					active: false,
					can_send_text: false,
					reason: 'per_identity_exhausted',
					reset_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
					cta: 'Create an account to keep using OpenMates.'
				}
			})
		});
	});
	await page.route('**/v1/anonymous/free-usage/status**', async (route: any) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				active: false,
				can_send_text: false,
				reason: 'per_identity_exhausted',
				reset_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
				cta: 'Create an account to keep using OpenMates.'
			})
		});
	});
}

async function mockAnonymousChatStream(page: any, anonymousRequests: Array<Record<string, unknown>>) {
	await page.exposeFunction('recordAnonymousChatStreamRequest', (body: Record<string, unknown>) => {
		anonymousRequests.push(body);
		return anonymousRequests.length;
	});
	await page.addInitScript(() => {
		const originalFetch = window.fetch.bind(window);
		window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/v1/anonymous/chat/stream')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
				const responseNumber = await (
					window as typeof window & {
						recordAnonymousChatStreamRequest: (body: Record<string, unknown>) => Promise<number>;
					}
				).recordAnonymousChatStreamRequest(body);
				return new Response(
					JSON.stringify({
						status: 'completed',
						messageId: `anonymous-assistant-${responseNumber}`,
						assistant: `Anonymous answer ${responseNumber}`,
						category: 'general_knowledge',
						modelName: 'test-model'
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json' }
					}
				);
			}
			return originalFetch(input, init);
		};
	});
}

async function mockDelayedAnonymousChatStream(
	page: any,
	anonymousRequests: Array<Record<string, unknown>>,
	responseDelayMs = 6000
) {
	await page.exposeFunction('recordDelayedAnonymousChatStreamRequest', (body: Record<string, unknown>) => {
		anonymousRequests.push(body);
		return anonymousRequests.length;
	});
	await page.addInitScript((delayMs: number) => {
		const originalFetch = window.fetch.bind(window);
		window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/v1/anonymous/chat/stream')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
				const responseNumber = await (
					window as typeof window & {
						recordDelayedAnonymousChatStreamRequest: (body: Record<string, unknown>) => Promise<number>;
					}
				).recordDelayedAnonymousChatStreamRequest(body);
				await new Promise((resolve) => setTimeout(resolve, delayMs));
				return new Response(
					JSON.stringify({
						status: 'completed',
						messageId: body.client_message_id,
						assistant: `Delayed anonymous answer ${responseNumber}`,
						category: 'general_knowledge',
						modelName: 'test-model'
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json' }
					}
				);
			}
			return originalFetch(input, init);
		};
	}, responseDelayMs);
}

async function mockProgressiveAnonymousChatStream(page: any, anonymousRequests: Array<Record<string, unknown>>) {
	await page.exposeFunction('recordProgressiveAnonymousChatStreamRequest', (body: Record<string, unknown>) => {
		anonymousRequests.push(body);
		return anonymousRequests.length;
	});
	await page.addInitScript((longSummary: string) => {
		const originalFetch = window.fetch.bind(window);
		window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/v1/anonymous/chat/stream')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
				const responseNumber = await (
					window as typeof window & {
						recordProgressiveAnonymousChatStreamRequest: (body: Record<string, unknown>) => Promise<number>;
					}
				).recordProgressiveAnonymousChatStreamRequest(body);
				const encoder = new TextEncoder();
				const assistantMessageId = `anonymous-progressive-assistant-${responseNumber}`;
				const taskId = `anonymous-task-${body.client_message_id}`;
				const writeEvent = (controller: ReadableStreamDefaultController<Uint8Array>, payload: Record<string, unknown>) => {
					controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
				};

				return new Response(
					new ReadableStream<Uint8Array>({
						async start(controller) {
							writeEvent(controller, {
								type: 'ai_task_initiated',
								chat_id: body.client_chat_id,
								user_message_id: body.client_message_id,
								ai_task_id: taskId,
								status: 'processing_started'
							});
							await new Promise((resolve) => setTimeout(resolve, 350));
							writeEvent(controller, {
								type: 'ai_typing_started',
								chat_id: body.client_chat_id,
								message_id: assistantMessageId,
								user_message_id: body.client_message_id,
								category: 'general_knowledge',
								model_name: 'test-model',
								provider_name: 'Test Provider',
								server_region: 'EU',
								title: 'Anonymous stream title',
								icon_names: ['ai'],
								task_id: taskId
							});
							await new Promise((resolve) => setTimeout(resolve, 350));
							writeEvent(controller, {
								type: 'ai_message_chunk',
								task_id: taskId,
								chat_id: body.client_chat_id,
								message_id: assistantMessageId,
								user_message_id: body.client_message_id,
								full_content_so_far: 'Partial anonymous stream with [anonymous event](embed:anonymous-event-ref)',
								sequence: 1,
								is_final_chunk: false,
								model_name: 'test-model'
							});
							await new Promise((resolve) => setTimeout(resolve, 2500));
							writeEvent(controller, {
								type: 'ai_message_chunk',
								task_id: taskId,
								chat_id: body.client_chat_id,
								message_id: assistantMessageId,
								user_message_id: body.client_message_id,
								full_content_so_far: 'Partial anonymous stream with [anonymous event](embed:anonymous-event-ref) complete',
								sequence: 2,
								is_final_chunk: true,
								model_name: 'test-model'
							});
							writeEvent(controller, {
								type: 'ai_task_ended',
								chatId: body.client_chat_id,
								taskId: taskId,
								status: 'completed'
							});
							writeEvent(controller, {
								type: 'post_processing_completed',
								chat_id: body.client_chat_id,
								task_id: taskId,
								follow_up_request_suggestions: [
									'Explain anonymous streaming in simpler terms',
									'Give practical examples of anonymous streaming',
									'What should I test next for anonymous chat',
									'Compare anonymous and signed-in streaming flows'
								],
								new_chat_request_suggestions: [],
								chat_summary: longSummary,
								chat_tags: [],
								harmful_response: 0,
								recommendations: []
							});
							controller.close();
						}
					}),
					{
						status: 200,
						headers: { 'content-type': 'text/event-stream' }
					}
				);
			}
			return originalFetch(input, init);
		};
	}, LONG_ANONYMOUS_CHAT_SUMMARY);
}

async function openDemoForEveryoneAndStartAnonymousChat(
	page: any,
	afterGoto?: () => Promise<void>
): Promise<void> {
	await page.goto(getE2EDebugUrl('/#chat-id=demo-for-everyone'), { waitUntil: 'domcontentloaded' });
	if (afterGoto) {
		await afterGoto();
	}
	await page.waitForLoadState('networkidle');
	await expect(page).toHaveURL(/chat-id=demo-for-everyone/, { timeout: 15000 });
	const newChatCta = page.getByTestId('new-chat-cta-fullwidth');
	await expect(newChatCta).toBeVisible({ timeout: 10000 });
	await newChatCta.click();
	await expect(newChatCta).toHaveCount(0, { timeout: 10000 });
	await expect(page.getByTestId('message-editor').locator('[contenteditable="true"]').first()).toBeVisible({
		timeout: 10000
	});
}

async function typeMessageText(page: any, text: string) {
	const editor = page.getByTestId('message-editor');
	const editable = editor.locator('[contenteditable="true"]').first();
	for (let attempt = 0; attempt < 3; attempt += 1) {
		await page.getByTestId('message-field').click();
		await expect(editor).toBeVisible({ timeout: 10000 });
		await expect(editable).toBeVisible({ timeout: 5000 });
		await editable.click();
		await page.waitForFunction(() => {
			const active = document.activeElement;
			return !!active && (active.getAttribute('data-testid') === 'message-editor' || !!active.closest?.('[data-testid="message-editor"]'));
		});
		await page.keyboard.press('Control+A');
		await page.keyboard.press('Backspace');
		await editable.pressSequentially(text);
		try {
			await expect(editor).toContainText(text, { timeout: 2000 });
			return editor;
		} catch (error) {
			if (attempt === 2) throw error;
			await page.waitForTimeout(250);
		}
	}
	return editor;
}

async function getAnonymousIndexedDbState(page: any) {
	return page.evaluate(
		() =>
			new Promise<{
				anonymousChats: Array<Record<string, unknown>>;
				anonymousMessages: Array<Record<string, unknown>>;
			}>((resolve, reject) => {
				const request = indexedDB.open('chats_db');
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const db = request.result;
					if (!db.objectStoreNames.contains('chats') || !(db.objectStoreNames.contains('messages') || db.objectStoreNames.contains('saved_messages_v34'))) {
						db.close();
						resolve({ anonymousChats: [], anonymousMessages: [] });
						return;
					}
					const transaction = db.transaction(['chats', (db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages')], 'readonly');
					const chatsRequest = transaction.objectStore('chats').getAll();
					const messagesRequest = transaction.objectStore(transaction.db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages').getAll();

					transaction.onerror = () => {
						db.close();
						reject(transaction.error);
					};
					transaction.oncomplete = () => {
						const anonymousChats = (chatsRequest.result as Array<Record<string, unknown>>).filter(
							(chat) => chat.is_anonymous === true
						);
						const anonymousChatIds = new Set(anonymousChats.map((chat) => chat.chat_id));
						const anonymousMessages = (messagesRequest.result as Array<Record<string, unknown>>).filter((message) =>
							anonymousChatIds.has(message.chat_id)
						);
						db.close();
						resolve({ anonymousChats, anonymousMessages });
					};
				};
			})
	);
}

test.describe('Anonymous free chat', () => {
	// contract-test: supporting surface=gui.web assertions=message-input.send.ownership
	test('guest Learning Mode sends anonymous request context', async ({ page }: { page: any }) => {
		test.setTimeout(60000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousActiveServerStatus(page);

		const anonymousRequests: Array<Record<string, unknown>> = [];
		await mockAnonymousChatStream(page, anonymousRequests);

		await openDemoForEveryoneAndStartAnonymousChat(page, async () => {
			await page.evaluate(() => {
				// Guest Learning Mode is a passcode-locked, browser-local record. The
				// passcode record below is a placeholder that must never reach a request.
				window.localStorage.setItem(
					'openmates.learningMode.guest',
					JSON.stringify({
						enabled: true,
						age_group: '10_12',
						collaborative_build: true,
						passcode: {
							hash: 'cGxhY2Vob2xkZXItaGFzaA==',
							salt: 'cGxhY2Vob2xkZXItc2FsdA==',
							iterations: 210000,
							algorithm: 'pbkdf2_sha256'
						},
						failed_attempts: 0,
						blocked_until: null
					})
				);
			});
		});

		await typeMessageText(page, 'Help me understand fractions');
		await expect(page.getByTestId('anonymous-terms-reminder')).toBeVisible({ timeout: 5000 });
		await page.locator('[data-action="send-message"]').click();

		await expect(page.getByTestId('message-assistant').filter({ hasText: 'Anonymous answer 1' })).toBeVisible({
			timeout: 10000
		});
		expect(anonymousRequests).toHaveLength(1);
		expect(anonymousRequests[0].learning_mode).toEqual({
			enabled: true,
			age_group: '10_12',
			collaborative_build: true,
			source: 'anonymous_session'
		});
		// No passcode, hash, salt or attempt data may leave the browser.
		const serialized = JSON.stringify(anonymousRequests[0]);
		expect(serialized).not.toContain('pbkdf2_sha256');
		expect(serialized).not.toContain('cGxhY2Vob2xkZXItaGFzaA==');
		expect(serialized).not.toContain('failed_attempts');
		expect(serialized).not.toContain('blocked_until');
	});

	// contract-test: supporting surface=gui.web assertions=message-input.privacy-context
	test('anonymous text chat shows terms reminder before send and feature notice in chat', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(120000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousActiveServerStatus(page);

		const anonymousRequests: Array<Record<string, unknown>> = [];
		await mockAnonymousChatStream(page, anonymousRequests);

		await openDemoForEveryoneAndStartAnonymousChat(page);

		await typeMessageText(page, 'Hello anonymous text');
		const termsReminder = page.getByTestId('anonymous-terms-reminder');
		await expect(termsReminder).toBeVisible({ timeout: 5000 });
		await expect(termsReminder).toContainText('By sending a message you accept the');
		await expect(termsReminder.getByRole('link', { name: 'Terms of service' })).toHaveAttribute(
			'target',
			'_blank'
		);
		await expect(termsReminder.getByRole('link', { name: 'Terms of service' })).toHaveAttribute(
			'href',
			/\/legal\/terms$/
		);
		await expect(termsReminder.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
			'target',
			'_blank'
		);
		await expect(termsReminder.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
			'href',
			/\/legal\/privacy$/
		);

		await page.getByTestId('input-dismiss-button').click();
		await expect(page.getByTestId('anonymous-terms-reminder')).toHaveCount(0);
		await expect(page.getByTestId('message-editor').locator('.ProseMirror')).toBeEmpty();
		const draftCard = page.getByTestId('resume-chat-draft-card').filter({ hasText: 'Hello anonymous text' });
		await expect(draftCard).toBeVisible();
		await expect(page.locator('[data-action="send-message"]')).toHaveCount(0);
		await draftCard.click();
		await expect(page.getByTestId('anonymous-terms-reminder')).toBeVisible({ timeout: 5000 });
		await expect(page.locator('[data-action="send-message"]')).toBeVisible({ timeout: 5000 });
		await page.locator('[data-action="send-message"]').click();

		await expect(termsReminder).toHaveCount(0);
		await expect(
			page.getByTestId('message-system').filter({
				hasText: 'You are using free anonymous credits.'
			})
		).toBeVisible({ timeout: 10000 });
		await expect(
			page.getByTestId('message-system').filter({
				hasText: 'By sending a message you accept the terms'
			})
		).toHaveCount(0);
		await expect(page.getByTestId('message-assistant').filter({ hasText: 'Anonymous answer 1' })).toBeVisible({
			timeout: 10000
		});

		expect(anonymousRequests).toHaveLength(1);
		expect(anonymousRequests[0].plaintext_message).toBe('Hello anonymous text');
		expect(anonymousRequests[0].message_history).toEqual([]);

		await typeMessageText(page, 'Second anonymous text');
		await page.locator('[data-action="send-message"]').click();
		await expect.poll(() => anonymousRequests.length, { timeout: 5000 }).toBe(2);
		await expect(page.getByTestId('message-assistant').filter({ hasText: 'Anonymous answer 2' })).toBeVisible({
			timeout: 10000
		});

		expect(JSON.stringify(anonymousRequests[1].message_history)).not.toContain(
			'By sending a message you accept the terms'
		);
		expect(JSON.stringify(anonymousRequests[1].message_history)).not.toContain(
			'You are using free anonymous credits.'
		);
		expect(anonymousRequests[1].message_history).toEqual([
			expect.objectContaining({ role: 'user', content: 'Hello anonymous text' }),
			expect.objectContaining({ role: 'assistant', content: 'Anonymous answer 1' })
		]);
		expect(anonymousRequests[1].client_chat_id).toBe(anonymousRequests[0].client_chat_id);

		expect(await page.evaluate(() => localStorage.getItem('openmates_anonymous_chats_v1'))).toBeNull();
		const anonymousState = await getAnonymousIndexedDbState(page);
		expect(anonymousState.anonymousChats.length).toBeGreaterThanOrEqual(1);
		const activeAnonymousMessages = anonymousState.anonymousMessages.filter(
			(message) => message.chat_id === anonymousRequests[0].client_chat_id
		);
		expect(activeAnonymousMessages).toHaveLength(5);
		expect(anonymousState.anonymousChats[0].anonymous_encrypted_chat_key).toBeTruthy();
		expect(anonymousState.anonymousChats[0].encrypted_chat_key).toBeNull();
		expect(anonymousState.anonymousChats[0].title).toBeUndefined();
		const rawAnonymousJson = JSON.stringify(anonymousState);
		expect(rawAnonymousJson).not.toContain('Hello anonymous text');
		expect(rawAnonymousJson).not.toContain('Anonymous answer 1');
		expect(rawAnonymousJson).not.toContain('By sending a message you accept the terms');
		expect(rawAnonymousJson).not.toContain('You are using free anonymous credits.');

		await page.reload({ waitUntil: 'domcontentloaded' });
		await expect.poll(async () => {
			const reloadedState = await getAnonymousIndexedDbState(page);
			return reloadedState.anonymousMessages.filter(
				(message) => message.chat_id === anonymousRequests[0].client_chat_id
			).length;
		}, { timeout: 15000 }).toBe(5);
		const reloadDiagnostics = await page.evaluate((chatId: string) => new Promise<{
			chatMessagesVersion: number | null;
			activeChatHasAnonymousEncryptedKey: boolean;
			activeChatIsAnonymous: boolean;
			rawMessageCount: number;
			indexedMessageCount: number;
			hasAnonymousSessionKey: boolean;
			hash: string;
			parsedChatId: string | null;
		}>((resolve, reject) => {
			const request = indexedDB.open('chats_db');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => {
				const db = request.result;
				const transaction = db.transaction(['chats', (db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages')], 'readonly');
				const chats = transaction.objectStore('chats');
				const messages = transaction.objectStore(transaction.db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages');
				const chatRequest = chats.get(chatId);
				const rawMessagesRequest = messages.getAll();
				const indexedMessagesRequest = messages.index('chat_id_created_at').getAll(
					IDBKeyRange.bound([chatId, -Infinity], [chatId, Infinity])
				);
				transaction.onerror = () => {
					db.close();
					reject(transaction.error);
				};
				transaction.oncomplete = () => {
					const rawMessages = rawMessagesRequest.result as Array<{ chat_id: string }>;
					const activeChat = chatRequest.result as { anonymous_encrypted_chat_key?: string; is_anonymous?: boolean; messages_v?: number } | undefined;
					db.close();
					resolve({
						chatMessagesVersion: (activeChat?.messages_v as number | undefined) ?? null,
						activeChatHasAnonymousEncryptedKey: !!activeChat?.anonymous_encrypted_chat_key,
						activeChatIsAnonymous: activeChat?.is_anonymous === true,
						rawMessageCount: rawMessages.filter((message) => message.chat_id === chatId).length,
						indexedMessageCount: indexedMessagesRequest.result.length,
						hasAnonymousSessionKey: !!sessionStorage.getItem('openmates_anonymous_chat_key'),
						hash: window.location.hash,
						parsedChatId: new URLSearchParams(window.location.hash.substring(1)).get('chat-id')
					});
				};
			};
		}), anonymousRequests[0].client_chat_id);
		const activeChat = page.getByTestId('active-chat-container');
		await expect(
			activeChat,
			`Anonymous reload diagnostics: ${JSON.stringify(reloadDiagnostics)}`
		).toHaveAttribute('data-current-chat-messages-version', '5', { timeout: 15000 });
		await expect(
			activeChat,
			`Anonymous reload diagnostics: ${JSON.stringify(reloadDiagnostics)}`
		).toHaveAttribute('data-current-message-count', '5', { timeout: 15000 });
		await expect(
			page.getByTestId('chat-history-content'),
			`Anonymous reload diagnostics: ${JSON.stringify(reloadDiagnostics)}`
		).toHaveAttribute('data-source-message-count', '5', {
			timeout: 15000
		});
		await expect(
			page.getByTestId('chat-history-content'),
			`Anonymous reload diagnostics: ${JSON.stringify(reloadDiagnostics)}`
		).toHaveAttribute('data-rendered-message-count', '5', {
			timeout: 15000
		});
		const reloadedSecondAnswer = page.getByTestId('message-assistant').filter({ hasText: 'Anonymous answer 2' });
		await page.getByTestId('message-assistant').last().scrollIntoViewIfNeeded();
		await expect(reloadedSecondAnswer).toBeVisible({
			timeout: 15000
		});

		await page.evaluate(() => sessionStorage.removeItem('openmates_anonymous_chat_key'));
		await page.reload({ waitUntil: 'domcontentloaded' });
		await expect.poll(async () => (await getAnonymousIndexedDbState(page)).anonymousChats.length).toBe(0);
		expect(await page.evaluate(() => localStorage.getItem('openmates_anonymous_chats_v1'))).toBeNull();
		await assertNoMissingTranslations(page);
	});

	// contract-test: supporting surface=gui.web assertions=message-input.send.ownership
	test('anonymous text send creates local chat UI before delayed response completes', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(60000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousActiveServerStatus(page);

		const anonymousRequests: Array<Record<string, unknown>> = [];
		await mockDelayedAnonymousChatStream(page, anonymousRequests);

		await openDemoForEveryoneAndStartAnonymousChat(page);

		await typeMessageText(page, 'Slow anonymous stream should still show my message');
		await page.locator('[data-action="send-message"]').click();

		await expect.poll(() => anonymousRequests.length, { timeout: 5000 }).toBe(1);
		await expect(
			page.getByTestId('message-user').filter({ hasText: 'Slow anonymous stream should still show my message' })
		).toBeVisible({ timeout: 2000 });
		await expect(page.getByTestId('pending-assistant-response')).toHaveCount(0); // JSON reply has not acknowledged processing yet
		await expect(page.getByTestId('message-assistant').filter({ hasText: 'Delayed anonymous answer 1' })).toHaveCount(0);

		await expect(page.getByTestId('message-assistant').filter({ hasText: 'Delayed anonymous answer 1' })).toBeVisible({
			timeout: 10000
		});
		await expect(page.getByTestId('typing-indicator')).toHaveCount(0, { timeout: 5000 });

		const anonymousState = await getAnonymousIndexedDbState(page);
		const activeAnonymousMessages = anonymousState.anonymousMessages.filter(
			(message) => message.chat_id === anonymousRequests[0].client_chat_id
		);
		expect(activeAnonymousMessages).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ role: 'user' }),
				expect.objectContaining({ role: 'assistant' })
			])
		);
		expect(new Set(activeAnonymousMessages.map((message) => message.message_id)).size).toBe(activeAnonymousMessages.length);
		await assertNoMissingTranslations(page);
	});

	// contract-test: supporting surface=gui.web assertions=message-input.send.ownership
	test('anonymous text send streams chunks and updates chat header before completion', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(60000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousActiveServerStatus(page);

		const anonymousRequests: Array<Record<string, unknown>> = [];
		await mockProgressiveAnonymousChatStream(page, anonymousRequests);

		await openDemoForEveryoneAndStartAnonymousChat(page);

		await typeMessageText(page, 'Stream anonymously like regular chat');
		await page.locator('[data-action="send-message"]').click();

		await expect.poll(() => anonymousRequests.length, { timeout: 5000 }).toBe(1);
		await expect(page.getByTestId('chat-header-provisional-title')).toContainText(
			'Stream anonymously like regular chat', { timeout: 2000 }
		);
		await expect(page.getByTestId('chat-header-title')).toContainText('Anonymous stream title', { timeout: 5000 });
		await expect(page.getByTestId('chat-header-provisional-title')).toHaveCount(0);
		await expect(page.getByTestId('typing-indicator')).toHaveCount(0); // status now lives inside the assistant response
		await expect(page.getByTestId('message-assistant').filter({ hasText: 'Partial anonymous stream' })).toBeVisible({
			timeout: 5000
		});
		const streamingInlineRef = page.getByRole('link', { name: 'anonymous event' });
		await expect(streamingInlineRef).toBeVisible({ timeout: 5000 });
		await expect(
			page.getByTestId('message-content').filter({ has: streamingInlineRef })
		).toHaveAttribute('data-streaming', 'true');
		await expect(
			page.getByTestId('message-assistant').filter({ has: streamingInlineRef })
		).toContainText(/Partial anonymous stream with\s*anonymous event\s*complete/, { timeout: 10000 });
		await expect(page.getByTestId('typing-indicator')).toHaveCount(0, { timeout: 5000 });
		await expect(streamingInlineRef).toBeVisible();
		await expect(
			page.getByTestId('message-content').filter({ has: streamingInlineRef })
		).toHaveAttribute('data-streaming', 'false');
		const headerSummary = page.getByTestId('chat-header-summary');
		await expect(headerSummary).toContainText('Anonymous streaming lifecycle completed', {
			timeout: 5000
		});
		await expect
			.poll(async () => headerSummary.evaluate((element: HTMLElement) => {
				const styles = window.getComputedStyle(element);
				const lineHeight = Number.parseFloat(styles.lineHeight);
				const maxVisibleHeight = lineHeight * 3;
				const clamp = styles.getPropertyValue('-webkit-line-clamp') || styles.getPropertyValue('line-clamp');
				const visibleHeight = element.getBoundingClientRect().height;
				const range = document.createRange();
				range.selectNodeContents(element);
				const elementRect = element.getBoundingClientRect();
				const visibleLineCount = new Set(
					Array.from(range.getClientRects())
						.filter((rect) => rect.width > 0 && rect.top >= elementRect.top - 1 && rect.bottom <= elementRect.bottom + 1)
						.map((rect) => Math.round(rect.top))
				).size;
				range.detach();
				const noHorizontalClip = element.scrollWidth <= element.clientWidth + 1;
				return (
					clamp === '3' &&
					styles.overflow === 'hidden' &&
					styles.whiteSpace === 'normal' &&
					noHorizontalClip &&
					visibleLineCount >= 2 &&
					visibleHeight <= maxVisibleHeight + 2
				);
			}), { timeout: 5000 })
			.toBe(true);
		await expect(page.getByTestId('follow-up-suggestion-item').first()).toContainText(
			'Explain anonymous streaming in simpler terms',
			{ timeout: 5000 }
		);
		const anonymousState = await getAnonymousIndexedDbState(page);
		const rawAnonymousJson = JSON.stringify(anonymousState);
		expect(rawAnonymousJson).not.toContain('Anonymous streaming lifecycle completed');
		expect(rawAnonymousJson).not.toContain('Explain anonymous streaming in simpler terms');
		expect(rawAnonymousJson).toContain('encrypted_chat_summary');
		expect(rawAnonymousJson).toContain('encrypted_follow_up_request_suggestions');
		await assertNoMissingTranslations(page);
	});

	// contract-test: supporting surface=gui.web assertions=message-input.send.ownership
	test('live anonymous text stream updates header and typing before terminal response', async ({
		page
	}: {
		page: any;
	}) => {
		test.skip(
			process.env.OPENMATES_LIVE_ANONYMOUS_CHAT_E2E !== '1',
			'Live anonymous model smoke is opt-in; mocked streaming tests cover the deterministic web contract.'
		);
		test.setTimeout(120000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousActiveServerStatus(page);
		const anonymousId = `e2e-live-anon-${Date.now()}-${Math.random().toString(16).slice(2)}`;
		await page.addInitScript((id: string) => {
			localStorage.removeItem('openmates:last-auth-method');
			localStorage.setItem('openmates_anonymous_id', id);
		}, anonymousId);

		await openDemoForEveryoneAndStartAnonymousChat(page);

		const prompt = `Capital of Spain? Anonymous lifecycle live check ${Date.now()}`;
		await typeMessageText(page, prompt);
		await page.locator('[data-action="send-message"]').click();

		await expect(page.getByTestId('chat-header-banner')).toContainText(/Creating new chat|Capital of Spain/, {
			timeout: 12000
		});
		await expect(page.getByTestId('chat-header-title')).toContainText('Capital of Spain', { timeout: 12000 });
		const responseActivity = page.locator('[data-testid="pending-assistant-response"], [data-testid="assistant-response-status"]');
		const activitySeen = responseActivity
			.first()
			.waitFor({ state: 'visible', timeout: 12000 })
			.then(async () => {
				await expect(responseActivity.first()).toBeVisible({ timeout: 1000 });
				return true;
			})
			.catch(() => false);
		const terminalAssistant = page
			.getByTestId('message-assistant')
			.filter({ hasText: /Madrid|Spain|Create an account to keep using OpenMates|Create a free account to keep chatting/i });
		await expect(terminalAssistant).toBeVisible({
			timeout: 90000
		});
		const terminalText = await terminalAssistant.first().innerText();
		if (!/Create an account to keep using OpenMates|Create a free account to keep chatting/i.test(terminalText)) {
			expect(await activitySeen).toBe(true);
			await expect(page.getByTestId('pending-assistant-response')).toHaveCount(0, { timeout: 10000 });
			await expect(page.getByTestId('chat-header-summary')).toBeVisible({ timeout: 30000 });
			await expect(page.getByTestId('follow-up-suggestion-item').first()).toBeVisible({ timeout: 30000 });
		}
		await assertNoMissingTranslations(page);
	});

	// contract-test: supporting surface=gui.web assertions=message-input.privacy-context
	test('anonymous text send becomes signup CTA when device budget is exhausted', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(60000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousExhaustedServerStatus(page);

		const streamRequests: string[] = [];
		page.on('request', (request: any) => {
			if (request.url().includes('/v1/anonymous/chat/stream')) {
				streamRequests.push(`${request.method()} ${request.url()}`);
			}
		});

		await openDemoForEveryoneAndStartAnonymousChat(page);

		await typeMessageText(page, 'Budget should hide send');
		await expect(page.locator('[data-action="send-message"]')).toHaveCount(0);
		await expect(page.locator('[data-action="sign-up-to-send"]')).toBeVisible();
		expect(streamRequests).toEqual([]);
		await assertNoMissingTranslations(page);
	});

	// contract-test: supporting surface=gui.web assertions=message-input.drafts.preview-persistence,message-input.send.ownership
	test('anonymous stream budget rejection keeps draft and does not create chat', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(60000);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.route('**/v1/settings/server-status', async (route: any) => {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify(anonymousActiveServerStatusBody())
			});
		});
		await page.route('**/v1/anonymous/free-usage/status**', async (route: any) => {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					active: true,
					can_send_text: true,
					reason: null,
					reset_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
					cta: 'Create an account to keep using OpenMates.'
				})
			});
		});

		const streamRequests: string[] = [];
		await page.route('**/v1/anonymous/chat/stream', async (route: any) => {
			const request = route.request();
			streamRequests.push(`${request.method()} ${request.url()}`);
			const body = request.postDataJSON();
			const taskId = 'anonymous-budget-rejected-task';
			const messageId = 'anonymous-budget-rejected-message';
			await route.fulfill({
				status: 200,
				contentType: 'text/event-stream',
				body: [
					{
						type: 'ai_task_initiated',
						chat_id: body.client_chat_id,
						user_message_id: body.client_message_id,
						ai_task_id: taskId,
						status: 'processing_started'
					},
					{
						type: 'ai_typing_started',
						chat_id: body.client_chat_id,
						message_id: messageId,
						user_message_id: body.client_message_id,
						category: 'general_knowledge',
						model_name: null,
						provider_name: null,
						server_region: null,
						title: 'Budget race should stay draft',
						icon_names: ['ai'],
						task_id: taskId
					},
					{
						type: 'ai_message_chunk',
						task_id: taskId,
						chat_id: body.client_chat_id,
						message_id: messageId,
						user_message_id: body.client_message_id,
						full_content_so_far: 'Create an account to keep using OpenMates.',
						sequence: 1,
						is_final_chunk: true,
						model_name: null,
						rejection_reason: 'budget_exhausted'
					},
					{
						type: 'ai_task_ended',
						chatId: body.client_chat_id,
						taskId: taskId,
						status: 'failed'
					}
				]
					.map((payload) => `data: ${JSON.stringify(payload)}\n\n`)
					.join('')
			});
		});

		await openDemoForEveryoneAndStartAnonymousChat(page);

		const prompt = 'Budget race should stay draft';
		const editor = await typeMessageText(page, prompt);
		await expect(page.locator('[data-action="send-message"]')).toBeVisible({ timeout: 5000 });
		await page.locator('[data-action="send-message"]').click();

		await expect(page.getByTestId('notification').filter({
			hasText: "You've reached the free usage limit. Sign up to continue."
		})).toBeVisible({ timeout: 5000 });
		const exhaustedNotification = page.getByTestId('notification').filter({
			hasText: "You've reached the free usage limit. Sign up to continue."
		});
		await expect(exhaustedNotification.getByTestId('notification-action')).toContainText('Sign up');
		await exhaustedNotification.getByTestId('notification-action').click();
		await expect(page.getByTestId('login-tabs')).toBeVisible({ timeout: 10000 });
		await expect(editor).toContainText(prompt);
		await expect(page.getByTestId('message-user').filter({ hasText: prompt })).toHaveCount(0);
		await expect(page.getByTestId('message-assistant').filter({ hasText: 'Create an account to keep using OpenMates.' })).toHaveCount(0);
		await expect(page.getByText('Create an account to keep using OpenMates.')).toHaveCount(0);
		await expect(page.getByTestId('typing-indicator')).toHaveCount(0);
		expect(streamRequests).toHaveLength(1);
		expect(await getAnonymousIndexedDbState(page)).toEqual({ anonymousChats: [], anonymousMessages: [] });
		await assertNoMissingTranslations(page);
	});

	// contract-test: supporting surface=gui.web assertions=message-input.privacy-context
	test('previously authenticated devices are not eligible for anonymous text send', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(60000);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.addInitScript(() => {
			localStorage.setItem('openmates:last-auth-method', 'email');
		});
		await mockAnonymousActiveServerStatus(page);

		const streamRequests: string[] = [];
		page.on('request', (request: any) => {
			if (request.url().includes('/v1/anonymous/chat/stream')) {
				streamRequests.push(`${request.method()} ${request.url()}`);
			}
		});

		await openDemoForEveryoneAndStartAnonymousChat(page);

		await typeMessageText(page, 'Previously logged in device should not get free usage');
		await expect(page.locator('[data-action="send-message"]')).toHaveCount(0);
		await expect(page.getByTestId('anonymous-terms-reminder')).toHaveCount(0);
		await expect(page.locator('[data-action="sign-up-to-send"]')).toBeVisible();
		await expect(page.locator('[data-action="sign-up-to-send"]')).toContainText('Login');
		expect(streamRequests).toEqual([]);
		await assertNoMissingTranslations(page);
	});

	// contract-test: supporting surface=gui.web assertions=message-input.embeds.gated-send
	test('anonymous file attachment is signup-gated without uploading file bytes', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(60000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousActiveServerStatus(page);

		const uploadRequests: string[] = [];
		page.on('request', (request: any) => {
			const url = request.url();
			if (
				url.includes('/upload') ||
				url.includes('/uploads') ||
				url.includes('/embeds') ||
				url.includes('/anonymous/chat/stream')
			) {
				uploadRequests.push(`${request.method()} ${url}`);
			}
		});

		await openDemoForEveryoneAndStartAnonymousChat(page);

		await page.getByTestId('message-file-input').setInputFiles({
			name: 'anonymous-empty-upload.pdf',
			mimeType: 'application/pdf',
			buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
		});
		await expect(page.getByTestId('anonymous-upload-signup-banner')).toHaveCount(0);
		await expect(page.locator('[data-testid="embed-preview"][data-app-id="pdf"][data-skill-id="read"]')).toBeVisible({ timeout: 5000 });
		await expect(page.getByText('anonymous-empty-upload.pdf')).toBeVisible({ timeout: 5000 });
		await expect(page.getByText('Signup to upload')).toBeVisible({ timeout: 5000 });
		await expect(page.locator('[data-action="send-message"]')).toHaveCount(0);
		await expect(page.locator('[data-action="sign-up-to-send"]')).toBeVisible({ timeout: 5000 });
		await expect.poll(() => uploadRequests).toEqual([]);
		await page.getByTestId('embed-full-width-wrapper').first().click({ button: 'right' });
		await page.getByTestId('embed-context-menu-delete').click();
		await expect(page.getByTestId('anonymous-upload-signup-banner')).toHaveCount(0);
		await expect(page.locator('[data-action="send-message"]')).toHaveCount(0);

		const editor = await typeMessageText(page, 'Please summarize this file after I sign up.');

		await page.getByTestId('message-file-input').setInputFiles({
			name: 'anonymous-upload.pdf',
			mimeType: 'application/pdf',
			buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
		});

		await expect(page.getByTestId('anonymous-upload-signup-banner')).toHaveCount(0);
		const pdfPreview = page.locator('[data-testid="embed-preview"][data-app-id="pdf"][data-skill-id="read"]');
		await expect(pdfPreview).toBeVisible({ timeout: 5000 });
		await expect(pdfPreview).toContainText('anonymous-upload.pdf');
		await expect(pdfPreview).toContainText('Signup to upload');
		await expect(page.locator('[data-action="sign-up-to-send"]')).toBeVisible({ timeout: 5000 });
		await expect(page.locator('[data-action="send-message"]')).toHaveCount(0);
		await expect(editor).toContainText('Please summarize this file after I sign up.');

		await expect.poll(() => uploadRequests).toEqual([]);

		await page.getByTestId('embed-full-width-wrapper').first().click({ button: 'right' });
		await page.getByTestId('embed-context-menu-delete').click();
		await expect(pdfPreview).toHaveCount(0);
		await expect(page.locator('[data-action="send-message"]')).toBeVisible({ timeout: 5000 });
		await assertNoMissingTranslations(page);
	});
	// contract-test: direct surface=gui.web assertions=message-input.signed-out-two-states
	test('guest send whose on-device privacy runtime never loads fails visibly and keeps an active Send', async ({
		page
	}: {
		page: any;
	}) => {
		test.setTimeout(90000);
		await page.setViewportSize({ width: 390, height: 844 });
		await mockAnonymousActiveServerStatus(page);
		const streamRequests: string[] = [];
		page.on('request', (request: any) => {
			if (request.url().includes('/v1/anonymous/chat/stream')) streamRequests.push(request.url());
		});
		await openDemoForEveryoneAndStartAnonymousChat(page);
		// Slow event networks: the privacy model and runtime downloads never finish.
		await page.route(/\.(tflite|onnx|task|bin|wasm)(\?|$)|pii-runtime|litert|mediapipe/i, () => new Promise(() => {}));

		const editor = await typeMessageText(page, 'Capital of France?');
		const send = page.locator('[data-action="send-message"]');
		await expect(send).toBeEnabled();
		await send.click();
		await expect(page.getByTestId('notification').filter({ hasText: /taking too long/i })).toBeVisible({ timeout: 30000 });
		await expect(editor).toContainText('Capital of France?');
		await page.getByTestId('message-field').click();
		await expect(send).toBeVisible({ timeout: 5000 });
		await expect(send).toBeEnabled();
		expect(streamRequests).toEqual([]);
		await assertNoMissingTranslations(page);
	});
});
