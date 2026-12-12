import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview

// Proposal review for the self-hosted "OpenMates API key" settings page (owner request 12 Dec):
// each key state renders its status, balance and single fix, from fixture data only, at phone width.
const base =
  '/dev/preview/settings/server/SettingsOpenMatesKeyView?theme=light&background=%23dbeafe&width=390&chrome=0';

const states: { variant: string; status: string; balance: string | null; text: string; opens?: string }[] = [
  { variant: 'connected', status: 'Connected', balance: '1,215', text: 'Buy credits on openmates.org', opens: 'billing/buy-credits' },
  { variant: 'lowBalance', status: 'Connected', balance: '240', text: 'Credits are running low' },
  { variant: 'waitingForApproval', status: 'Waiting for approval', balance: null, text: 'Approve this server' },
  { variant: 'keyRejected', status: 'Key rejected', balance: null, text: 'openmates server ai key openmates' },
  { variant: 'notSetUp', status: 'Not set up', balance: null, text: 'Create a key on openmates.org', opens: 'developers/api-keys' }
];

for (const state of states) {
  // contract-test: direct surface=gui.web assertions=self-host-cloud-key.settings.balance-page
  test(`OpenMates key settings page shows the ${state.variant} state`, async ({ page }, testInfo) => {
    // The preview shell loads server status on its own; the page itself must not query any key status.
    const keyRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/v1/') && /api-key|openmates-key|cloud-key/.test(request.url())) keyRequests.push(request.url());
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}&variant=${state.variant}`);
    await waitForComponentPreview(page);
    const card = page.getByTestId('openmates-key-page');
    await expect(card).toBeVisible();
    await expect(card).toContainText('OpenMates API key');
    await expect(card).toContainText(state.status);
    await expect(card).toContainText(state.text);
    await expect(card).toContainText('Chats, files, memories, accounts and keys stay on this server');
    if (state.balance) {
      await expect(card).toContainText(state.balance);
      await expect(card).toContainText('Credits left on this key');
    } else {
      await expect(card).not.toContainText('Credits left on this key');
    }
    // playwright-determinism: allow (the shared SettingsBalanceDisplay icon has no test id)
    const coin = card.locator('.balance-icon');
    if (state.balance) {
      // The coin is drawn from the icon mask, not a bare filled square.
      await expect(coin).not.toHaveCSS('mask-image', 'none');
    }
    if (state.variant === 'notSetUp') {
      // No key is set, so no key hint is shown.
      await expect(card).not.toContainText('sk-api-');
    }
    const command = card.getByTestId('openmates-key-command');
    if (await command.count()) {
      // The command stays readable: not a dark block hiding dark text.
      await expect(command.first()).not.toHaveCSS('background-color', 'rgb(0, 0, 0)');
      await expect(command.first()).toBeVisible();
    }
    if (state.opens) {
      // The one action opens the matching page of the official web app in a new tab.
      const popup = page.waitForEvent('popup');
      await card.getByTestId('openmates-key-action').click();
      expect((await popup).url()).toContain(`openmates.org/#settings/${state.opens}`);
    }
    const box = await card.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(390);
    expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(keyRequests).toEqual([]);
    await testInfo.attach(`${state.variant}-390`, { body: await card.screenshot(), contentType: 'image/png' });
  });
}
