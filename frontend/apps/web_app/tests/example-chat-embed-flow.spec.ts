import { expect, test } from './helpers/cookie-audit';

// playwright-account: not_required reason=real_static_public_example_logged_out
for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  // contract-test: direct surface=gui.web assertions=chats.rendering.embed-prose-flow,public-example-chats.transcript.safe-rendering
  test(`the public plumber example keeps its next steps below the draft at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/#chat-id=example-private-plumber-email', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('example-chat-badge')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('activity-history-wrapper')).toBeHidden();

    const reminder = page.getByRole('link', { name: 'reminder', exact: true });
    const answer = page.getByTestId('message-content').filter({ has: reminder });
    const email = answer.getByTestId('embed-preview');
    await expect(email).toContainText('Inquiry regarding kitchen tap repair');
    const list = answer.locator('.ProseMirror > ol'); // playwright-determinism: allow (editor-generated list has no test id)
    const steps = list.locator(':scope > li');
    await expect(steps).toHaveCount(2);
    await expect(steps.first()).toContainText('to check for their reply');
    await expect(steps.nth(1)).toContainText('inspecting the cartridge or washer');
    const reminderInList = steps.first().getByRole('link', { name: 'reminder', exact: true });
    await expect(reminderInList).toBeVisible();
    await expect(reminderInList).toHaveCSS('display', 'inline');
    await expect.poll(async () => {
      const [emailBox, firstBox, secondBox] = await Promise.all([
        email.boundingBox(), steps.first().boundingBox(), steps.nth(1).boundingBox(),
      ]);
      return !!emailBox && !!firstBox && !!secondBox
        && emailBox.y + emailBox.height <= firstBox.y + 1
        && firstBox.y + firstBox.height <= secondBox.y + 1;
    }, { message: 'The email card leaves room for both numbered steps' }).toBe(true);
    await testInfo.attach(`plumber-example-${viewport.width}`, {
      body: await answer.screenshot(), contentType: 'image/png',
    });
  });
}
