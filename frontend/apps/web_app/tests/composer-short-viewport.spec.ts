// playwright-account: not_required reason=public_guest_composer
/**
 * Composer fit on short visible viewports (signed-out start screen).
 *
 * On iPhone with the keyboard open the start-screen suggestions, the anonymous
 * terms reminder and a tall draft once pushed the composer's action row (send
 * button, input actions) below the keyboard. The composer must stay pinned to
 * the bottom of the visual viewport with its actions fully visible; the
 * suggestions give way when there is no room. Phones simulate the keyboard by
 * shrinking `visualViewport` (helpers/visual-viewport-keyboard.ts); tablets and
 * desktops run without a keyboard. Each case runs in light and dark mode and
 * attaches a named screenshot.
 */
import type { Locator, Page, TestInfo } from '@playwright/test';
import { test, expect } from './helpers/cookie-audit';
import { focusComposer } from './helpers/composer-focus';
import { installKeyboardViewport, setKeyboardViewport, visibleViewportBand } from './helpers/visual-viewport-keyboard';
import { getE2EDebugUrl } from './signup-flow-helpers';

type ViewportCase = { width: number; height: number; keyboard: boolean };

const CASES: ViewportCase[] = [
  { width: 320, height: 568, keyboard: true },
  { width: 375, height: 667, keyboard: true },
  { width: 390, height: 844, keyboard: true },
  { width: 430, height: 932, keyboard: true },
  { width: 768, height: 1024, keyboard: false },
  { width: 1024, height: 1366, keyboard: false },
  { width: 1280, height: 800, keyboard: false },
  { width: 1920, height: 1080, keyboard: false },
];

const LONG_DRAFT = [
  'Plan a week of vegetarian dinners for two people.',
  'Each dinner should take less than thirty minutes.',
  'Include a shopping list grouped by aisle.',
  'Avoid mushrooms and keep the spice level mild.',
  'Suggest one dessert for the weekend.',
  'Add the total estimated cost at the end.',
].join(' ');

async function mockGuestTextSend(page: Page): Promise<void> {
  const freeUsage = {
    active: true,
    can_send_text: true,
    reason: null,
    reset_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    cta: 'Create an account to keep using OpenMates.',
  };
  await page.route('**/v1/settings/server-status', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      is_self_hosted: false,
      payment_enabled: true,
      server_edition: 'development',
      domain: 'app.dev.openmates.org',
      ai_models_configured: true,
      anonymous_free_usage: freeUsage,
    }),
  }));
  await page.route('**/v1/anonymous/free-usage/status**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(freeUsage),
  }));
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  expect(bounds, 'element must be rendered').not.toBeNull();
  return bounds!;
}

function intersects(a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function expectComposerFits(page: Page, label: string): Promise<void> {
  const field = page.getByTestId('message-field');
  const actions = page.getByTestId('action-buttons');
  const sendOrCta = page.locator('[data-testid="composer-send-button"], [data-testid="composer-account-cta"], [data-testid="composer-send-loading"]').first();
  const editor = page.getByTestId('message-editor');
  await expect(editor, `${label}: editor visible`).toBeVisible();
  await expect(actions, `${label}: action row visible`).toBeVisible();

  // Layout settles after the keyboard resize frame and the height transitions.
  await expect.poll(async () => {
    const band = await visibleViewportBand(page);
    const row = await actions.boundingBox();
    return !!row && row.y >= band.top - 1 && row.y + row.height <= band.bottom + 1;
  }, { message: `${label}: input action row inside the visible viewport`, timeout: 10000 }).toBe(true);

  const band = await visibleViewportBand(page);
  for (const [name, locator] of [['action row', actions], ['message field', field], ['editor', editor]] as const) {
    const bounds = await box(locator);
    expect(bounds.y, `${label}: ${name} top inside the visible viewport`).toBeGreaterThanOrEqual(band.top - 1);
    if (name !== 'editor') {
      expect(bounds.y + bounds.height, `${label}: ${name} bottom inside the visible viewport`).toBeLessThanOrEqual(band.bottom + 1);
    }
  }
  if (await sendOrCta.isVisible()) {
    const send = await box(sendOrCta);
    expect(send.y, `${label}: send button top visible`).toBeGreaterThanOrEqual(band.top - 1);
    expect(send.y + send.height, `${label}: send button bottom visible`).toBeLessThanOrEqual(band.bottom + 1);
  }

  const suggestions = page.locator('[data-testid="chat-welcome-suggestions"], [data-testid="start-screen-suggestions-slot"]').first();
  if (await suggestions.isVisible()) {
    // The suggestions rail shrinks with a height transition; judge the settled layout.
    await expect.poll(async () => {
      const suggestionBox = await suggestions.boundingBox();
      if (!suggestionBox) return 'none';
      const overlaps = [];
      if (intersects(suggestionBox, await box(field))) overlaps.push('input');
      if (intersects(suggestionBox, await box(actions))) overlaps.push('action row');
      return overlaps.join(', ') || 'none';
    }, { message: `${label}: suggestions do not overlap the input or the action row`, timeout: 5000 }).toBe('none');
  }
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const viewportCase of CASES) {
    const { width, height, keyboard } = viewportCase;
    const caseName = `${width}x${height}-${colorScheme}${keyboard ? '-keyboard' : ''}`;

    test.describe(`composer fit ${caseName}`, () => {
      test.use({ viewport: { width, height }, hasTouch: keyboard, colorScheme });

      // contract-test: direct surface=gui.web assertions=message-input.layout.responsive-parity,message-input.actions.visibility
      test(`keeps the composer actions visible on the signed-out start screen (${caseName})`, async ({ page }, testInfo) => {
        test.setTimeout(90000);
        await mockGuestTextSend(page);
        await installKeyboardViewport(page);
        await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('active-chat-container')).toBeVisible({ timeout: 20000 });
        const skipInterests = page.getByTestId('guest-interest-skip');
        if (await skipInterests.isVisible({ timeout: 3000 }).catch(() => false)) {
          await skipInterests.click();
        }

        await focusComposer(page);
        if (keyboard) {
          // A phone keyboard covers about 45% of the screen.
          await setKeyboardViewport(page, Math.round(height * 0.55), 0);
        }
        await expectComposerFits(page, `${caseName} focused`);
        await attachScreenshot(page, testInfo, `${caseName}-focused`);

        // A long draft grows the editor and shows the terms reminder; the actions must stay visible.
        await page.getByTestId('message-editor').getByRole('textbox').pressSequentially(LONG_DRAFT, { delay: 0 });
        await expect(page.getByTestId('message-editor')).toContainText('total estimated cost');
        await expectComposerFits(page, `${caseName} long draft`);
        const terms = page.getByTestId('anonymous-terms-reminder');
        if (await terms.isVisible()) {
          const termsBox = await box(terms);
          expect(intersects(termsBox, await box(page.getByTestId('action-buttons'))), `${caseName}: terms do not cover the actions`).toBe(false);
        }
        await attachScreenshot(page, testInfo, `${caseName}-long-draft`);
      });
    });
  }
}
