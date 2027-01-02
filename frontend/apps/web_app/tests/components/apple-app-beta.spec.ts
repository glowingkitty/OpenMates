// contract-test-file: supporting
/**
 * Public Apple app beta (TASK-8596): landing header "Get the app", the Get the app
 * section, the newsletter without "Apple app beta updates" and the start-screen card.
 * Everything waits for the single launch switch (APPLE_APP_BETA_LIVE in
 * packages/public-site/src/appleBeta.ts); `?apple_beta_preview=1` shows the launch state.
 * Assertions: marketing-landing.apple-app-beta, continue-carousel.app-beta-card.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview

const TESTFLIGHT = 'https://testflight.apple.com/join/jbHpeV9F';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const NATIVE_SHELL = `${IPHONE} OpenMatesApp/0.37.0 (124)`;

const landing = (width: number, live: boolean) =>
  `/dev/preview/landing/LandingPage?${new URLSearchParams({ theme: 'light', background: '#dbeafe', width: String(width), chrome: '0', ...(live ? { apple_beta_preview: '1' } : {}) })}`;
// Default fixture: the appointment is due today; `appointmentLater` puts it three days ahead.
const startRow = (live: boolean, { theme = 'light', variant = '' }: { theme?: 'light' | 'dark'; variant?: string } = {}) =>
  `/dev/preview/welcome/StartScreenRowPreviewHarness?chrome=0&theme=${theme}${variant ? `&variant=${variant}` : ''}${live ? '&apple_beta_preview=1' : ''}`;

async function openLanding(page: Page, width: number, live: boolean): Promise<void> {
  await page.route('**/v1/settings/server-status', route => route.fulfill({ json: { anonymous_free_usage: { active: true, can_send_text: true } } }));
  await page.setViewportSize({ width, height: 844 });
  await page.goto(landing(width, live), { waitUntil: 'domcontentloaded' });
  await waitForComponentPreview(page, 30_000);
  await expect(page.getByTestId('landing-page')).toBeVisible();
}

/** The visible slot pill shows exactly one title line and one subtitle line, nothing cut off. */
async function expectSingleLinePill(page: Page, label: string): Promise<void> {
  const pill = page.getByTestId('start-screen-upcoming-entry');
  for (const part of ['start-screen-upcoming-title', 'start-screen-upcoming-time']) {
    const node = pill.getByTestId(part);
    const [lineHeight, height, overflow] = await node.evaluate(el => [parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3, el.getBoundingClientRect().height, el.scrollWidth - el.clientWidth]);
    expect(height, `${label} ${part} is one line`).toBeLessThan(lineHeight * 1.6);
    expect(overflow, `${label} ${part} is not cut off`).toBeLessThanOrEqual(1);
    // ...and stays inside the pill (a no-shrink subtitle can spill out, e.g. toward the X in RTL).
    const [box, pillBox] = [(await node.boundingBox())!, (await pill.boundingBox())!];
    expect(box.x, `${label} ${part} inside the pill`).toBeGreaterThanOrEqual(pillBox.x - 1);
    expect(box.x + box.width, `${label} ${part} inside the pill`).toBeLessThanOrEqual(pillBox.x + pillBox.width + 1);
  }
}

async function expectInsideViewport(page: Page, testId: string): Promise<void> {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x, testId).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, testId).toBeLessThanOrEqual(width + 1);
}

test.describe('iPhone browser', () => {
  test.use({ userAgent: IPHONE, hasTouch: true, isMobile: true });

  // contract-test: direct surface=gui.web assertions=marketing-landing.apple-app-beta
  test('landing offers the app for iPhone, iPad and Mac once the beta is live', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    // Reduced motion shows each section's final content (and its links) without the intro story.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openLanding(page, 375, true);
    const header = page.getByTestId('public-site-header');
    const getTheApp = header.getByTestId('landing-get-the-app');
    await expect(getTheApp).toHaveText('Get the app');
    await expect(getTheApp).toHaveAttribute('href', TESTFLIGHT);
    await expect(header.getByTestId('landing-open-web-app')).toHaveText('Open web app');
    for (const id of ['landing-get-the-app', 'landing-open-web-app', 'landing-language-button']) await expectInsideViewport(page, id);
    // The smaller web app link sits to the left of the primary button.
    const linkBox = (await header.getByTestId('landing-open-web-app').boundingBox())!;
    expect(linkBox.x).toBeLessThan((await getTheApp.boundingBox())!.x);
    await testInfo.attach('apple-beta-header-375', { body: await header.screenshot(), contentType: 'image/png' });

    const section = page.getByTestId('landing-get-the-app-section');
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByRole('heading', { level: 2 })).toHaveText('Get OpenMates for iPhone, iPad and Mac');
    await expect(section.getByTestId('landing-testflight-link')).toHaveAttribute('href', TESTFLIGHT);
    await expect(section.getByTestId('landing-android-note')).toHaveText('Android is coming next.');
    await expect(section).not.toContainText('coming soon');
    await testInfo.attach('apple-beta-section-375', { body: await section.screenshot(), contentType: 'image/png' });

    const newsletter = page.getByTestId('landing-newsletter');
    await newsletter.scrollIntoViewIfNeeded();
    await expect(newsletter.locator('input[type="checkbox"]')).toHaveCount(2);
    await expect(newsletter).not.toContainText('Apple app beta');
    const email = (await newsletter.locator('input[type="email"]').boundingBox())!;
    expect(email.x + email.width).toBeLessThanOrEqual(376);
    await testInfo.attach('apple-beta-newsletter-375', { body: await newsletter.screenshot(), contentType: 'image/png' });

    await expect(page.getByTestId('landing-devices-get-the-app')).toHaveAttribute('href', '#get-the-app');
  });

  // contract-test: direct surface=gui.web assertions=marketing-landing.apple-app-beta
  test('landing stays unchanged until the launch switch is on', async ({ page }) => {
    await openLanding(page, 375, false);
    await expect(page.getByTestId('landing-get-the-app')).toHaveCount(0);
    await expect(page.getByTestId('landing-open-web-app')).toHaveText('Open Web App');
    await expect(page.getByTestId('landing-get-the-app-section')).toHaveCount(0);
    await expect(page.getByTestId('landing-newsletter').locator('input[type="checkbox"]')).toHaveCount(3);
  });

  // contract-test: direct surface=gui.web assertions=continue-carousel.app-beta-card
  test('app card takes the appointment slot in one row and opens TestFlight', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      (window as unknown as { openedUrls: string[] }).openedUrls = [];
      window.open = ((url?: string | URL) => { (window as unknown as { openedUrls: string[] }).openedUrls.push(String(url)); return null; }) as typeof window.open;
    });
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [320, 375, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(startRow(true, { theme, variant: 'appointmentLater' }), { waitUntil: 'domcontentloaded' });
        await waitForComponentPreview(page);
        await page.evaluate(() => localStorage.removeItem('openmates.startAppCard.dismissedAt'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForComponentPreview(page);
        const card = page.getByTestId('start-screen-app-card');
        await expect(card).toBeVisible();
        // One slot: the appointment three days ahead waits behind the app card.
        await expect(page.getByTestId('start-screen-upcoming-slot')).toHaveCount(1);
        await expect(page.getByTestId('start-screen-upcoming-entry')).toHaveCount(1);
        await expect(card.getByTestId('start-screen-upcoming-title')).toHaveText('Get the app');
        await expect(card.getByTestId('start-screen-upcoming-time')).toHaveText('Beta for Apple devices');
        await expectSingleLinePill(page, 'app card');
        const appHeight = (await card.getByTestId('start-screen-upcoming-entry').boundingBox())!.height;
        const rowBottom = await page.getByTestId('recent-chats-scroll-container').evaluate(node => node.getBoundingClientRect().bottom);
        expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(rowBottom);
        await expectInsideViewport(page, 'start-screen-app-card');
        // The X sits beside the pill, keeps a 44px tap area and adds no height.
        const dismiss = card.getByTestId('start-screen-app-card-dismiss');
        const [pillBox, dismissBox] = [(await card.getByTestId('start-screen-upcoming-entry').boundingBox())!, (await dismiss.boundingBox())!];
        expect(dismissBox.height).toBeLessThanOrEqual(pillBox.height);
        expect(dismissBox.x).toBeGreaterThanOrEqual(pillBox.x + pillBox.width - 1);
        expect(await dismiss.evaluate(node => {
          const rect = node.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left - 5, rect.top + rect.height / 2);
          return hit === node;
        })).toBe(true);
        expect((await card.boundingBox())!.height).toBeLessThanOrEqual(pillBox.height + 1);
        await testInfo.attach(`slot-app-card-${theme}-${width}`, { body: await page.getByTestId('start-row-harness').screenshot(), contentType: 'image/png' });

        if (width === 375 && theme === 'light') {
          await card.getByTestId('start-screen-upcoming-entry').click();
          expect(await page.evaluate(() => (window as unknown as { openedUrls: string[] }).openedUrls)).toEqual([TESTFLIGHT]);
        }

        // Closing the card frees the slot for the appointment, at the same height.
        await dismiss.click();
        await expect(card).toHaveCount(0);
        const entry = page.getByTestId('start-screen-upcoming-entry');
        await expect(entry.getByTestId('start-screen-upcoming-title')).toHaveText('Dentist appointment');
        await expect(entry.getByTestId('start-screen-upcoming-time')).toHaveText('Friday, 15:30');
        expect(Math.abs((await entry.boundingBox())!.height - appHeight)).toBeLessThanOrEqual(1);
        await testInfo.attach(`slot-after-close-${theme}-${width}`, { body: await page.getByTestId('start-row-harness').screenshot(), contentType: 'image/png' });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForComponentPreview(page);
        await expect(page.getByTestId('start-row-harness')).toBeVisible();
        await expect(page.getByTestId('start-screen-app-card')).toHaveCount(0);
        await expect(page.getByTestId('start-screen-upcoming-title')).toHaveText('Dentist appointment');

        // An appointment due within 24 hours takes the slot even while the card is not closed.
        await page.evaluate(() => localStorage.removeItem('openmates.startAppCard.dismissedAt'));
        await page.goto(startRow(true, { theme }), { waitUntil: 'domcontentloaded' });
        await waitForComponentPreview(page);
        await expect(page.getByTestId('start-screen-upcoming-time')).toHaveText('Today, 15:30');
        await expect(page.getByTestId('start-screen-app-card')).toHaveCount(0);
        await expect(page.getByTestId('start-screen-upcoming-entry')).toHaveCount(1);
        await testInfo.attach(`slot-due-today-${theme}-${width}`, { body: await page.getByTestId('start-row-harness').screenshot(), contentType: 'image/png' });
      }
    }
  });

  // contract-test: direct surface=gui.web assertions=continue-carousel.app-beta-card
  test('start screen card waits for the launch switch', async ({ page }) => {
    await page.goto(startRow(false), { waitUntil: 'domcontentloaded' });
    await waitForComponentPreview(page);
    await expect(page.getByTestId('start-row-harness')).toBeVisible();
    await expect(page.getByTestId('start-screen-app-card')).toHaveCount(0);
  });
});

// Longer translations stay on one title line and one subtitle line on the narrowest phone.
// Every shipped language except English (covered above).
for (const locale of ['de-DE', 'zh-CN', 'es-ES', 'fr-FR', 'pt-BR', 'ru-RU', 'ja-JP', 'ko-KR', 'it-IT', 'tr-TR', 'vi-VN', 'id-ID', 'pl-PL', 'nl-NL', 'ar-SA', 'hi-IN', 'th-TH', 'cs-CZ', 'sv-SE', 'he-IL']) {
  test.describe(`iPhone browser in ${locale}`, () => {
    test.use({ userAgent: IPHONE, hasTouch: true, isMobile: true, locale });

    // contract-test: direct surface=gui.web assertions=continue-carousel.app-beta-card
    test(`app card keeps one line each at 320px (${locale})`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 320, height: 700 });
      await page.goto(startRow(true, { variant: 'appointmentLater' }), { waitUntil: 'domcontentloaded' });
      await waitForComponentPreview(page);
      const card = page.getByTestId('start-screen-app-card');
      await expect(card).toBeVisible();
      await expect(card.getByTestId('start-screen-upcoming-title')).not.toHaveText('Get the app');
      await expectSingleLinePill(page, locale);
      await expectInsideViewport(page, 'start-screen-app-card');
      await testInfo.attach(`slot-app-card-${locale}-320`, { body: await card.screenshot(), contentType: 'image/png' });
    });
  });
}

test.describe('Mac browser', () => {
  test.use({ userAgent: MAC });

  // contract-test: direct surface=gui.web assertions=marketing-landing.apple-app-beta,continue-carousel.app-beta-card
  test('Mac visitors also get the app', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await openLanding(page, 1440, true);
    const header = page.getByTestId('public-site-header');
    await expect(header.getByTestId('landing-get-the-app')).toHaveAttribute('href', TESTFLIGHT);
    await testInfo.attach('apple-beta-header-1440', { body: await header.screenshot(), contentType: 'image/png' });
    const section = page.getByTestId('landing-get-the-app-section');
    await section.scrollIntoViewIfNeeded();
    await testInfo.attach('apple-beta-section-1440', { body: await section.screenshot(), contentType: 'image/png' });
    await page.goto(startRow(true, { variant: 'appointmentLater' }), { waitUntil: 'domcontentloaded' });
    await waitForComponentPreview(page);
    await expect(page.getByTestId('start-screen-app-card')).toBeVisible();
    await testInfo.attach('apple-beta-card-1440', { body: await page.getByTestId('start-row-harness').screenshot(), contentType: 'image/png' });
  });
});

test.describe('Windows browser', () => {
  test.use({ userAgent: WINDOWS });

  // contract-test: direct surface=gui.web assertions=marketing-landing.apple-app-beta,continue-carousel.app-beta-card
  test('Windows keeps Open Web App and gets no card', async ({ page }) => {
    await openLanding(page, 1440, true);
    await expect(page.getByTestId('landing-get-the-app')).toHaveCount(0);
    await expect(page.getByTestId('landing-open-web-app')).toHaveText('Open Web App');
    await page.goto(startRow(true, { variant: 'appointmentLater' }), { waitUntil: 'domcontentloaded' });
    await waitForComponentPreview(page);
    await expect(page.getByTestId('start-row-harness')).toBeVisible();
    await expect(page.getByTestId('start-screen-app-card')).toHaveCount(0);
  });
});

test.describe('native app shell', () => {
  test.use({ userAgent: NATIVE_SHELL, hasTouch: true, isMobile: true });

  // contract-test: direct surface=gui.web assertions=marketing-landing.apple-app-beta,continue-carousel.app-beta-card
  test('the native app never shows the offer', async ({ page }) => {
    await openLanding(page, 375, true);
    await expect(page.getByTestId('landing-get-the-app')).toHaveCount(0);
    await page.goto(startRow(true, { variant: 'appointmentLater' }), { waitUntil: 'domcontentloaded' });
    await waitForComponentPreview(page);
    await expect(page.getByTestId('start-row-harness')).toBeVisible();
    await expect(page.getByTestId('start-screen-app-card')).toHaveCount(0);
  });
});
