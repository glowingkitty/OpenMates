/* eslint-disable @typescript-eslint/no-require-imports -- Existing Playwright helpers expose CommonJS exports. */
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/cookie-audit';
import { createIsolatedBrowserContext, declareTestState } from './helpers/chat-test-helpers';
import { managePersistedChatFixtures, runPairedSdk } from './helpers/persisted-chat-fixture';

const { loginToTestAccount, setChatSidebarOpen, startNewChat, waitForChatReady } = require('./helpers/chat-test-helpers');
const {
  createWorkflowCliHome, loginWorkflowCliViaPair, removeWorkflowCliHome, workflowApiUrl,
} = require('./helpers/workflow-cli-e2e-helpers');
test.use({ viewport: { width: 390, height: 844 } });

const secondDeviceState = declareTestState({
  auth: 'Fresh login with the same test account',
  browserStorage: 'fresh',
  account: 'Disposable isolated test account',
  chat: 'Both fixture chats already saved on the server',
  notifications: 'No setup',
  securityReminders: 'No setup',
});

const row = (page: Page) => page.getByTestId('recent-chats-scroll-container');
const card = (page: Page, chatId: string) => row(page).locator(`[data-chat-id="${chatId}"]`);

async function expectFirstCentredChat(page: Page, chatId: string) {
  const carousel = row(page);
  const firstCard = carousel.getByTestId(/^(?:start-row-(?:inspiration|active)-card|continue-priority-card|resume-chat-(?:large|draft)-card)$/).first();
  await expect(firstCard).toHaveAttribute('data-chat-id', chatId, { timeout: 30_000 });
  await expect.poll(async () => {
    const [frame, first] = await Promise.all([carousel.boundingBox(), card(page, chatId).boundingBox()]);
    return frame && first ? Math.abs((frame.x + frame.width / 2) - (first.x + first.width / 2)) : Infinity;
  }).toBeLessThanOrEqual(2);
}

function createChat(apiUrl: string, cliHome: string, title: string, createdAt: number, lastMessageAt: number): string {
  const data = runPairedSdk<{ chats: { id: string }[] }>(apiUrl, cliHome, `
    const user = await client.whoAmI();
    const masterKey = client.getMasterKeyBytes();
    const chatKey = randomBytes(32);
    const id = randomUUID();
    process.stdout.write(JSON.stringify({
      userId: user.id,
      chats: [{
        id,
        created_at: input.createdAt,
        updated_at: input.lastMessageAt,
        last_edited_overall_timestamp: input.lastMessageAt,
        encrypted_title: await encrypt(input.title, chatKey),
        encrypted_chat_key: await encrypt(chatKey, masterKey),
        seed_message: {
          message_id: randomUUID(),
          encrypted_content: await encrypt(input.title, chatKey),
          encrypted_sender_name: await encrypt('User', chatKey)
        }
      }]
    }));
  `, { title, createdAt, lastMessageAt });
  managePersistedChatFixtures(data, 'seed');
  return data.chats[0].id;
}

async function openCreatedChat(page: Page, chatId: string, message: string) {
  await page.goto(`/#chat-id=${chatId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('message-user').first()).toContainText(message, { timeout: 30_000 });
}

// contract-test: direct surface=gui.web assertions=continue-carousel.newest-chat-first
test('the newly created chat stays first on return, reload and a second device', async ({ baseURL, browser, page }, testInfo) => {
  test.setTimeout(300_000);
  expect(process.env.OPENMATES_CI_ISOLATED).toBe('1');
  const apiUrl = workflowApiUrl();
  const cliHome = createWorkflowCliHome('recent-chat-order');
  const olderTitle = 'Weekend trip to the coast';
  const newerTitle = 'Packing for a mountain hike';
  const now = Math.floor(Date.now() / 1000);
  let oldChatId: string;
  let newChatId: string;
  try {
    await loginWorkflowCliViaPair(page, apiUrl, cliHome, 'RECENT_CHAT_ORDER');
    // Pairing opens Settings. Start from a clean document before testing chat navigation.
    await page.goto('about:blank');
    // Persist both chats in the real isolated account. The older chat has
    // newer activity, so ordering by activity also fails this regression.
    oldChatId = createChat(apiUrl, cliHome, olderTitle, now - 120, now - 5);
    await openCreatedChat(page, oldChatId, olderTitle);
    newChatId = createChat(apiUrl, cliHome, newerTitle, now - 30, now - 30);
    await openCreatedChat(page, newChatId, newerTitle);
  } finally {
    removeWorkflowCliHome(cliHome);
  }
  await setChatSidebarOpen(page, false);
  await startNewChat(page);
  await expectFirstCentredChat(page, newChatId);
  await testInfo.attach('recent-chats-newest-first-phone', { body: await page.screenshot(), contentType: 'image/png' });

  // Viewing an older chat used to give it the first slot.
  await card(page, oldChatId).click();
  await expect(page).toHaveURL(new RegExp(`chat-id=${oldChatId}`));
  await startNewChat(page);
  await expectFirstCentredChat(page, newChatId);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectFirstCentredChat(page, newChatId);

  const otherDevice = await createIsolatedBrowserContext(browser, secondDeviceState, {
    baseURL, viewport: { width: 1280, height: 900 },
  });
  try {
    const otherPage = await otherDevice.newPage();
    await loginToTestAccount(otherPage);
    await waitForChatReady(otherPage);
    await startNewChat(otherPage);
    await expectFirstCentredChat(otherPage, newChatId);
    await testInfo.attach('recent-chats-newest-first-second-device', { body: await otherPage.screenshot(), contentType: 'image/png' });
  } finally {
    await otherDevice.close();
  }
});
