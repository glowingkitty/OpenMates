import type { Locator, Page } from '@playwright/test';
import { expect } from './cookie-audit';
import { openProjectFile, shot } from './live-collab';
import { createProject, submitQuickCreate } from './project-quick-create';
import { naturalProjectName } from './project-names';
import { focusComposer } from './composer-focus';
import { startNewChat, waitForChatReady } from './chat-test-helpers';

interface Reply {
	prompt: (question: string) => string;
	verify: (page: Page) => Promise<void>;
}

async function askFromEmbed(page: Page, viewer: Locator, question: string, reply: Reply, inExistingChat = false) {
	const assistantMessages = page.getByTestId('message-assistant');
	const previousReplies = inExistingChat ? await assistantMessages.count() : 0;
	const input = viewer.getByTestId('apps-request-textarea');
	await expect(input).toBeInViewport();
	await input.click();
	await expect(input).toBeFocused();
	await input.fill(reply.prompt(question));
	await viewer.getByTestId('apps-request-submit').click();
	const message = page.getByTestId('message-user').last();
	await expect(message).toContainText(question, { timeout: 60_000 });
	await expect(message.getByTestId('embed-preview').first()).toBeVisible({ timeout: 60_000 });
	if (inExistingChat) await expect(assistantMessages.nth(previousReplies)).toBeVisible({ timeout: 120_000 });
	await reply.verify(page);
	await waitForChatReady(page);
	const chatId = await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id');
	expect(chatId).toBeTruthy();
	return { chatId, message };
}

export async function verifyProjectEmbedFollowUp(page: Page, reply: Reply) {
	const projectName = naturalProjectName('Workshop planning');
	const projectId = await createProject(page, projectName);
	const fileName = 'Cedar workshop notes';
	await page.goto('/new/doc', { waitUntil: 'domcontentloaded' });
	const embedId = await submitQuickCreate(page, 'document', fileName, projectId);
	const projectViewer = page.getByTestId('project-embed-viewer');
	const status = projectViewer.getByTestId('live-header-status');
	await expect(status).toHaveAttribute('data-status', 'saved');
	const headUrl = new URL('/v1/embeds/' + encodeURIComponent(embedId) + '/encrypted',
		process.env.OPENMATES_E2E_API_URL ?? page.url());
	headUrl.searchParams.set('project_id', projectId);
	const readRevision = async (): Promise<number> => {
		const response = await page.request.get(headUrl.toString());
		expect(response.status(), 'encrypted Project document head').toBe(200);
		const { embed } = await response.json();
		expect(embed.version_number).toEqual(expect.any(Number));
		return embed.version_number;
	};
	const initialRevision = await readRevision();
	const note = 'The room for the first workshop session is Linden.';
	const documentEditor = projectViewer.getByTestId('docs-editor-content');
	await documentEditor.click();
	await page.keyboard.insertText(note);
	await expect(documentEditor).toContainText(note);
	// Closing the live editor flushes pending changes to the encrypted revision.
	await projectViewer.getByTestId('docs-edit-button').click();
	await expect.poll(readRevision, { timeout: 60_000 }).toBeGreaterThan(initialRevision);

	await openProjectFile(page, projectId, fileName);
	await expect(projectViewer).toContainText(note, { timeout: 30_000 });
	const fromProject = await askFromEmbed(page, projectViewer, 'What is the room named in this document?', reply);
	await expect(page.getByTestId('focus-pill-label')).toContainText(projectName);
	await shot(page, 'project-follow-up-in-focus');

	await fromProject.message.getByTestId('embed-preview').first().getByTestId('result-preview-expand').click();
	const viewer = page.getByTestId('embed-fullscreen-container').filter({ has: page.getByTestId('embed-followup-composer') });
	const fromChat = await askFromEmbed(page, viewer, 'What room is named for the first session?', reply, true);
	expect(fromChat.chatId).toBe(fromProject.chatId);
	await shot(page, 'inline-follow-up-stays-in-chat');

	await focusComposer(page);
	const editor = page.getByTestId('message-editor').locator('[contenteditable="true"]').first();
	await editor.fill(fileName);
	const result = page.getByTestId('project-embed-search-result')
		.and(page.locator(`[data-embed-id="${embedId}"]`));
	await expect(result).toHaveAttribute('data-embed-id', embedId, { timeout: 60_000 });
	await expect(result).toContainText(`Document · ${projectName}`);
	// The active focus pill must leave the existing chat's search results clickable.
	await result.click({ trial: true, timeout: 10_000 });
	await shot(page, 'decrypted-name-type-and-project');

	await startNewChat(page);
	await focusComposer(page);
	await expect(page.getByTestId('chat-welcome-suggestions')).toBeVisible();
	await editor.fill(fileName);
	await result.click({ timeout: 60_000 });
	const fromSearch = await askFromEmbed(page, viewer, 'Which room should I go to for this workshop?', reply);
	expect(fromSearch.chatId).not.toBe(fromProject.chatId);
	await expect(page.getByTestId('focus-pill-label')).toContainText(projectName);
	await shot(page, 'search-follow-up-in-new-project-chat');
	await page.goto(`/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
	const projectChats = page.getByTestId('project-chats-section');
	for (const { chatId } of [fromProject, fromSearch]) {
		await expect(projectChats.locator(`[data-chat-id="${chatId}"]`)).toBeVisible({ timeout: 60_000 });
	}
	await projectChats.scrollIntoViewIfNeeded();
	await shot(page, 'both-new-chats-in-project');
}
