import { expect, test } from './helpers/cookie-audit';
import { app, site, useWebsitePreview, watchPrivateStartup, website } from './helpers/website-preview';

// playwright-account: not_required reason=isolated_runner_local_public_website
useWebsitePreview();

const ORANGE = 'rgb(210, 73, 12)';
const release = '/news/introducing-openmates-v011';
const post = '/blog/better-guardrails-for-agentic-coding';
type Page = import('@playwright/test').Page;

async function expectNoSidewaysScroll(page: Page, name: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} scrolls sideways`).toBeLessThanOrEqual(1);
}

/** Every visible main button is orange with white text, starts with an icon and stays inside the screen. */
async function expectMainButtons(page: Page): Promise<void> {
  const buttons = page.locator('[data-main-button]:visible');
  expect(await buttons.count()).toBeGreaterThan(0);
  for (const button of await buttons.all()) {
    await expect(button).toHaveCSS('background-color', ORANGE);
    await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(button.locator('svg')).toHaveCount(1);
    expect(await button.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.scrollWidth <= element.clientWidth + 1 && box.left >= 0 && box.right <= innerWidth + 1;
    }), `cut off: ${await button.textContent()}`).toBe(true);
  }
}

for (const [device, width, height] of [['small phone', 320, 640], ['phone', 390, 844], ['iPad', 820, 1180], ['laptop', 1440, 900]] as const) {
  // contract-test: direct surface=gui.web assertions=marketing-landing.day-on-the-start-page,marketing-landing.main-buttons,marketing-landing.independent-scroll
  test(`the start page tells one day and fits on a ${device}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const noPrivateStartup = watchPrivateStartup(page);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height });
    await page.goto(site('/'), { waitUntil: 'networkidle' });
    const landing = page.getByTestId('landing-page');
    await expect(landing.getByRole('heading', { level: 1 })).toHaveText('AI that shows you its work');
    await expect(page.getByTestId('landing-hero-open')).toHaveAttribute('href', `${app}/`);
    expect(await landing.locator('time').allTextContents()).toEqual(['7:30', '10:00', '14:00', '16:00', '21:00']);
    await testInfo.attach(`start-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    for (const heading of await landing.getByRole('heading', { level: 2 }).all()) {
      await heading.scrollIntoViewIfNeeded();
      await expect(heading).toBeInViewport();
    }
    await expect.poll(() => landing.locator('img:not([loading="lazy"]), .gr img, .dev img').evaluateAll(images => images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
    await expectNoSidewaysScroll(page, `start page ${width}`);
    await expectMainButtons(page);
    await testInfo.attach(`start-${width}-end`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(new URL(page.url()).hash, 'reading never changes the address').toBe('');
    await page.reload({ waitUntil: 'load' });
    expect(errors).toEqual([]);
    noPrivateStartup();
  });

  // contract-test: direct surface=gui.web assertions=public-publications.controls.consistent-navigation,marketing-landing.main-buttons
  test(`news, blog and articles fit on a ${device}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height });
    for (const [name, route] of [['news', '/news'], ['blog', '/blog'], ['release', release], ['post', post], ['german-news', '/de/news']] as const) {
      await page.goto(site(route), { waitUntil: 'load' });
      await expect(page.getByTestId('newsroom-surface')).toBeVisible();
      await expectNoSidewaysScroll(page, `${name} ${width}`);
      await expectMainButtons(page);
      await testInfo.attach(`${name}-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    }
    expect(errors).toEqual([]);
  });
}

// contract-test: direct surface=gui.web assertions=marketing-landing.day-on-the-start-page
test('reading from morning to night never moves the page while pictures load', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(site('/'), { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const heights = await page.evaluate(async () => {
    const seen = new Set<number>([document.documentElement.scrollHeight]);
    const end = document.documentElement.scrollHeight - innerHeight;
    for (let y = 0; y <= end; y += 12) {
      scrollTo({ top: y, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(resolve));
      seen.add(document.documentElement.scrollHeight);
    }
    return [...seen];
  });
  expect(heights, 'the page keeps one height').toHaveLength(1);
  await expect(page.getByTestId('site-footer')).toBeInViewport();
});

// contract-test: direct surface=gui.web assertions=marketing-landing.day-on-the-start-page
for (const [language, cents] of [['en', 'cents'], ['de', 'Cent']] as const) {
  test(`six real chats show what they cost, cheapest first, ${language}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(site(`/?lang=${language}`), { waitUntil: 'load' });
    await page.locator('a[href="#prices"]').first().click();
    const prices = page.getByTestId('landing-prices');
    await expect(prices).toBeInViewport();
    const cards = prices.getByTestId('landing-price');
    await expect(cards).toHaveCount(6);
    const credits = await cards.evaluateAll(all => all.map(card => Number((card as HTMLElement).dataset.credits)));
    expect(credits).toEqual([...credits].sort((a, b) => a - b));
    for (const card of await cards.all()) {
      await card.scrollIntoViewIfNeeded();
      await expect(card.locator('b')).toHaveText(new RegExp(`^[\\d.,]+ ${cents}$`));
      expect(await card.getAttribute('href')).toMatch(/\/example\/[\w-]+$/);
      await expect.poll(() => card.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
    await expect(prices.getByTestId('landing-all-prices')).toHaveAttribute('href', `${app}/docs#apps`);
    await testInfo.attach(`prices-${language}`, { body: await prices.screenshot(), contentType: 'image/png' });
  });
}

// contract-test: direct surface=gui.web assertions=marketing-landing.films-when-visible
test('films load and play only while they are visible', async ({ page }) => {
  const films: string[] = [];
  page.on('request', request => { if (request.url().endsWith('.mp4')) films.push(new URL(request.url()).pathname); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(site('/'), { waitUntil: 'networkidle' });
  const videos = page.getByTestId('landing-page').locator('video');
  await expect(videos).toHaveCount(6);
  await expect.poll(() => films.includes('/site/call.mp4')).toBe(true);
  expect(films).not.toContain('/site/eve.mp4');
  await expect(videos.last()).not.toHaveAttribute('src', /.+/);
  await expect(videos.first()).toHaveJSProperty('paused', false);
  await videos.last().scrollIntoViewIfNeeded();
  await expect.poll(() => films.includes('/site/eve.mp4')).toBe(true);
  await expect(videos.last()).toHaveJSProperty('paused', false);
  await expect(videos.first()).toHaveJSProperty('paused', true);
});

// contract-test: direct surface=gui.web assertions=marketing-landing.films-when-visible
test('reduced motion keeps films still until the visitor starts them', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(site('/'), { waitUntil: 'networkidle' });
  const film = page.getByTestId('landing-page').locator('video').first();
  await film.scrollIntoViewIfNeeded();
  await expect(film).toHaveJSProperty('controls', true);
  await expect(film).toHaveJSProperty('paused', true);
});

// contract-test: direct surface=gui.web assertions=marketing-landing.day-on-the-start-page
test('the line at the edge follows the time of day and turns white in the night', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(site('/'), { waitUntil: 'networkidle' });
  const rail = page.locator('#rail');
  await expect(rail.locator('#now')).toHaveText('7:00');
  await expect(rail).not.toHaveClass(/\bn\b/);
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await expect(rail.locator('#now')).toHaveText('23:30');
  await expect(rail).toHaveClass(/\bn\b/);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  // contract-test: direct surface=gui.web assertions=marketing-landing.independent-scroll,marketing-landing.day-on-the-start-page,public-publications.controls.consistent-navigation
  test('every page stays readable and its links work', async ({ page }) => {
    await page.goto(site('/'));
    await expect(page.getByTestId('landing-page').getByRole('heading', { level: 2 })).not.toHaveCount(0);
    await expect(page.getByTestId('landing-page').locator('video').first()).toHaveAttribute('poster', '/site/call.jpg');
    await page.getByTestId('site-footer').getByRole('link', { name: 'News', exact: true }).click();
    await expect(page.getByTestId('news-entry').first()).toBeVisible();
    await page.getByTestId('news-filter-release').click();
    await expect(page).toHaveURL(site('/news?show=release'));
    await expect(page.getByTestId('news-list')).toHaveAttribute('data-filter', 'release');
    await page.getByTestId('landing-language-button').click();
    await page.getByTestId('landing-language-panel').getByRole('link', { name: 'Deutsch', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  });
});

// contract-test: direct surface=gui.web assertions=public-publications.controls.consistent-navigation,public-publications.routes.localized-archives
test('one list shows releases, posts, social posts and press, and each filter narrows it', async ({ page }) => {
  await page.goto(site('/news'), { waitUntil: 'networkidle' });
  const list = page.getByTestId('news-list');
  const entries = page.getByTestId('news-entry');
  const all = await entries.count();
  let sum = 0;
  for (const [kind, address] of [['release', '/news?show=release'], ['blog', '/blog'], ['social', '/news?show=social'], ['press', '/news?show=press']] as const) {
    await page.getByTestId(`news-filter-${kind}`).click();
    await expect(list).toHaveAttribute('data-filter', kind);
    await expect(page).toHaveURL(site(address));
    await expect(page.getByTestId(`news-filter-${kind}`)).toHaveAttribute('aria-current', 'true');
    const kinds = await entries.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-kind')));
    expect(kinds.length, kind).toBeGreaterThan(0);
    expect(new Set(kinds)).toEqual(new Set([kind]));
    sum += kinds.length;
  }
  expect(sum, 'every entry belongs to exactly one filter').toBe(all);
  for (const link of await page.locator('[data-testid="news-entry"][data-kind="press"]').all()) {
    expect(new URL((await link.getAttribute('href'))!).origin).not.toBe(website);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  await page.getByTestId('news-filter-all').click();
  await expect(entries).toHaveCount(all);
  await page.goto(site('/news#blog'));
  await expect(list).toHaveAttribute('data-filter', 'blog');
  await page.getByTestId('press-link').click();
  await expect(page.locator('#press')).toBeInViewport();
});

// contract-test: direct surface=gui.web assertions=public-publications.controls.consistent-navigation
test('the contents of a long post follow the reading position', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(site(post), { waitUntil: 'networkidle' });
  const contents = page.getByTestId('article-contents').getByRole('link');
  expect(await contents.count()).toBeGreaterThan(2);
  const third = contents.nth(2);
  await third.click();
  await expect(page.locator((await third.getAttribute('href'))!)).toBeInViewport();
  await expect(third).toHaveAttribute('aria-current', 'true');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('article-contents')).toBeHidden();
});
