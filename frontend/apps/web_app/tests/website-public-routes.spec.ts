import { expect, test } from './helpers/cookie-audit';
import { api, app, site, useWebsitePreview, watchPrivateStartup, website } from './helpers/website-preview';
import publicationManifest from '../../../packages/public-site/src/publications/publicationManifest.v1.json';
import newsReleases from '../../../packages/public-site/src/generated/newsReleases.generated.json';

useWebsitePreview();

// playwright-account: not_required reason=isolated_runner_local_public_website
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createVideoProofRuntime, defineVideoProof } = require('./helpers/video-proof');
const headerProof = defineVideoProof({
  id: 'standalone-public-header', title: 'The public website header', surface: 'web',
  devices: ['web-phone', 'web-laptop'], domain: 'landing.dev.openmates.org',
  transcript: [{ id: 'header', text: 'The website shows the complete OpenMates logo, a News link and a rightmost orange button that opens the app.', checkpoint: 'header', devices: ['web-phone', 'web-laptop'] }],
  assertions: [{ id: 'landing.public-header', checkpoint: 'header', visual: 'The shared standalone header has a complete wordmark, a News link and an orange app button with an icon, without workspace tabs.', devices: ['web-phone', 'web-laptop'] }],
  tutorial: { readingWordsPerSecond: 3, minimumHoldMs: 900, maximumHoldMs: 2500 },
});


async function assertPublicHeader(page: import('@playwright/test').Page) {
  await expect(page.getByTestId('sidebar-toggle')).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: /archive/i })).toHaveCount(0);
  const header = page.getByTestId('public-site-header');
  const language = await page.locator('html').getAttribute('lang');
  const mode = await header.getAttribute('data-language-mode');
  await expect(header).toBeVisible();
  await expect(header.getByRole('link', { name: language === 'de' ? 'OpenMates Startseite' : 'OpenMates home' })).toHaveAttribute('href', site(`/?lang=${language}`));
  await expect(header.locator('.wordmark')).toHaveText('OpenMates');
  await expect(header.getByTestId('landing-open-web-app')).toHaveAttribute('href', `${app}/${mode === 'manual' ? `?lang=${language}` : ''}`);
  await expect(header.getByTestId('landing-open-web-app')).toHaveText(language === 'de' ? 'App öffnen' : 'Open the app');
  await expect(header.getByTestId('landing-open-web-app').locator('svg')).toBeVisible();
  await expect(header.getByTestId('landing-open-web-app')).toHaveCSS('background-color', 'rgb(210, 73, 12)');
  await expect(page.getByTestId('site-footer').getByTestId('landing-language-button')).toHaveText(language === 'de' ? 'Deutsch' : 'English');
  await expect(page.locator('.workspace-nav, [data-testid^="landing-nav-"]')).toHaveCount(0);
  await expect(page.getByTestId('header-login-signup-btn')).toHaveCount(0);
}
const blog = publicationManifest.publications.find((record) => record.kind === 'blog');
const release = newsReleases[0];
if (!blog || !release) throw new Error('Canonical public blog/news records are required for route coverage');


// contract-test: direct surface=gui.web assertions=marketing-landing.app-metadata-defaults
test('the supplied-events Calendar example is removed from the web app', async ({ request }) => {
  const response = await request.get('/example/calendar-week-from-supplied-events');
  expect(response.status()).toBe(404);
});

// contract-test: direct surface=gui.web assertions=marketing-landing.independent-scroll,marketing-landing.destinations,marketing-landing.public-content
test('standalone landing and publication indexes are server-rendered without app startup', async ({ page, request }) => {
  const noPrivateStartup = watchPrivateStartup(page);
  for (const route of ['/', '/news', '/blog', '/de/news', '/de/blog']) {
    const response = await request.get(site(route));
    expect(response.status(), `${route} must be served by the website`).toBe(200);
    const html = await response.text();
    expect(html).toContain('<main');
    expect(html).toContain('rel="canonical"');
    expect(html).not.toContain('login-wrapper');
    await page.goto(site(route), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main')).toBeVisible();
    await assertPublicHeader(page);
    if (route === '/') {
      await expect(page).toHaveTitle('OpenMates — AI that shows you its work');
      await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'OpenMates — AI that shows you its work');
      await expect(page.locator('meta[name="twitter:title"]')).toHaveAttribute('content', 'OpenMates — AI that shows you its work');
      await expect(page.getByTestId('landing-page')).toBeVisible();
      await expect(page.getByTestId('landing-open-web-app')).toHaveAttribute('href', `${app}/`);
      await expect(page.locator('.workspace-nav, [data-testid^="landing-nav-"]')).toHaveCount(0);
      expect(await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
      await expect(page.locator('link[rel="stylesheet"]')).not.toHaveCount(0);
      const stylesheet = await page.locator('link[rel="stylesheet"]').first().getAttribute('href');
      expect((await request.get(new URL(stylesheet!, website).href)).status()).toBe(200);
    } else {
      await expect(page.getByTestId('newsroom-surface')).toBeVisible();
      await expect(page.getByTestId('landing-newsletter')).toBeVisible();
    }
  }
  noPrivateStartup();
});

// contract-test: direct surface=gui.web assertions=marketing-landing.public-content,marketing-landing.destinations
test('canonical news and blog details render in English and German', async ({ page, request }) => {
  const noPrivateStartup = watchPrivateStartup(page);
  for (const locale of ['en', 'de'] as const) {
    for (const [section, record] of [['news', release], ['blog', blog]] as const) {
      const route = `${locale === 'de' ? '/de' : ''}/${section}/${record.slug}`;
      const response = await request.get(site(route));
      expect(response.status(), route).toBe(200);
      const html = await response.text();
      expect(html).toContain('<meta name="description"');
      expect(html).toContain(`href="${site(route)}"`);
      await page.goto(site(route), { waitUntil: 'domcontentloaded' });
      await assertPublicHeader(page);
      await expect(page.getByTestId('newsroom-surface')).toContainText(record.locales[locale]?.title ?? record.locales.en.title);
      await expect(page.locator('article, [data-testid="newsroom-article"]')).not.toHaveCount(0);
    }
  }
  noPrivateStartup();
});

// contract-test: direct surface=gui.web assertions=public-publications.routes.localized-archives,public-publications.seo.crawlable
test('switches the developer blog between distinct English and German slugs', async ({ page, request }) => {
  const noPrivateStartup = watchPrivateStartup(page);
  const en = '/blog/build-with-ai-openmates-rest-api-cli-sdk';
  const de = '/de/blog/mit-ki-entwickeln-openmates-rest-api-cli-sdk';
  await page.goto(site(en));
  for (const [locale, route, alternateLocale, alternateRoute, title, imageHeading, imageUsage, nextLanguage] of [
    ['en', en, 'de', de, 'Build with AI: OpenMates REST API, CLI, and SDKs', 'A picture can be part of a decision', 'their image tokens use the same free allowance or account credits', 'Deutsch'],
    ['de', de, 'en', en, 'Mit KI entwickeln: REST-API, CLI und SDKs von OpenMates', 'Ein Bild kann Teil einer Entscheidung sein', 'Ihre Bildtokens verbrauchen dasselbe kostenlose Kontingent oder Kontoguthaben', 'English'],
    ['en', en, 'de', de, 'Build with AI: OpenMates REST API, CLI, and SDKs', 'A picture can be part of a decision', 'their image tokens use the same free allowance or account credits', null]
  ] as const) {
    await expect(page).toHaveURL(site(route));
    await assertPublicHeader(page);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', site(route));
    await expect(page.locator(`link[hreflang="${locale}"]`)).toHaveAttribute('href', site(route));
    await expect(page.locator(`link[hreflang="${alternateLocale}"]`)).toHaveAttribute('href', site(alternateRoute));
    await expect(page.locator('link[hreflang="x-default"]')).toHaveAttribute('href', site(en));
    const article = page.locator('.article-markdown');
    await expect(article).toContainText('OpenMatesSignupRequiredError');
    await expect(article).toContainText('detail.signup_required: true');
    await expect(article.getByRole('heading', { name: imageHeading, exact: true })).toBeVisible();
    await expect(article).toContainText(imageUsage);
    await expect(article).toContainText('randomUUID()');
    await expect(article).toContainText('uuid.uuid4()');
    await expect(article).toContainText('data_base64');
    await expect(article).not.toContainText('X-OpenMates-Anonymous-ID');
    await expect(article).not.toContainText('OPENMATES_ANONYMOUS_ID');
    await expect(article).not.toContainText('anonymous: true');
    await expect(article).not.toContainText('anonymous=True');
    await expect(article).toContainText('new OpenMates()');
    await expect(article).toContainText('om = OpenMates()');
    const restExample = article.locator('code.language-bash').filter({ hasText: '/v1/anonymous/apps/ai/skills/decide' });
    await expect(restExample).toContainText("-H 'Content-Type: application/json'");
    const statusExample = article.locator('code.language-bash').filter({ hasText: '/v1/anonymous/free-usage/status' });
    await expect(statusExample).toHaveText('curl https://api.openmates.org/v1/anonymous/free-usage/status');
    for (const language of ['typescript', 'python', 'bash']) {
      const code = article.locator(`code.language-${language}`).filter({ has: page.locator('.hljs-string') }).first();
      const token = code.locator('.hljs-string').first();
      await expect(token).toBeAttached();
      expect(await token.evaluate(el => getComputedStyle(el).color)).not.toBe(
        await code.evaluate(el => getComputedStyle(el).color)
      );
    }
    if (nextLanguage) {
      await page.getByTestId('landing-language-button').click();
      await page.getByTestId('landing-language-panel').getByRole('link', { name: nextLanguage, exact: true }).click();
    }
  }
  const sitemap = await request.get(site('/sitemap.xml'));
  // Local preview stays unindexed; publications.test.ts verifies localized production sitemap entries.
  expect(sitemap.status()).toBe(404);
  noPrivateStartup();
});

for (const width of [390, 1440]) {
  // contract-test: direct surface=gui.web assertions=marketing-landing.destinations,marketing-landing.public-content,marketing-landing.language-theme
  test(`public article language switching preserves its route and shared header (${width}px)`, async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    const noPrivateStartup = watchPrivateStartup(page);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: width < 760 ? 844 : 900 });
    const proof = createVideoProofRuntime(headerProof, {
      device: width < 760 ? 'web-phone' : 'web-laptop',
      attach: testInfo.attach.bind(testInfo), captureFrame: () => page.screenshot(),
    });
    for (const [section, record] of [['news', release], ['blog', blog]] as const) {
      const route = `/${section}/${record.slug}`;
      await page.goto(site(route), { waitUntil: 'domcontentloaded' });
      await assertPublicHeader(page);
      await page.getByTestId('landing-language-button').click();
      await page.getByTestId('landing-language-panel').getByRole('link', { name: 'Deutsch', exact: true }).click();
      await expect(page).toHaveURL(site(`/de${route}`));
      const root = page.getByTestId('newsroom-surface');
      await expect(root).toHaveAttribute('data-locale', 'de');
      await expect(root).toContainText(record.locales.de?.title ?? record.locales.en.title);
      await assertPublicHeader(page);
      await expect(page.getByTestId('landing-open-web-app')).toHaveText('App öffnen');
      expect(await page.evaluate(() => localStorage.getItem('preferredLanguage'))).toBe('de');
      await page.getByTestId('landing-language-button').click();
      await page.getByTestId('landing-language-panel').getByRole('link', { name: 'English', exact: true }).click();
      await expect(page).toHaveURL(site(route));
      await expect(root).toHaveAttribute('data-locale', 'en');
      await assertPublicHeader(page);
      expect(await page.evaluate(() => localStorage.getItem('preferredLanguage'))).toBe('en');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', site(route));
    }
    await proof.assert('landing.public-header', async () => {
      await assertPublicHeader(page);
      expect(await page.getByTestId('newsroom-surface').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    });
    await testInfo.attach(`public-article-header-${width}px`, { body: await page.screenshot(), contentType: 'image/png' });
    await proof.checkpoint('header');
    await proof.attach();
    expect(errors).toEqual([]);
    noPrivateStartup();
  });
}

// contract-test: direct surface=gui.web assertions=marketing-landing.destinations,marketing-landing.public-content
test('older newsletter links reach the sign-up on the news page in the same language', async ({ page }) => {
  for (const [locale, route] of [['en', '/news'], ['de', '/de/news']] as const) {
    for (const anchor of ['newsletter', 'testflight-signup']) {
      await page.goto(site(`/?lang=${locale}#${anchor}`), { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(site(`${route}?lang=${locale}#newsletter`));
      await expect(page.getByTestId('newsroom-surface')).toHaveAttribute('data-locale', locale);
      await expect(page.getByTestId('landing-newsletter')).toBeInViewport();
      await expect(page.locator('#newsletter input[type="email"]')).toBeVisible();
    }
  }
});

// contract-test: direct surface=gui.web assertions=marketing-landing.public-content
test('privacy, terms, and imprint are full styled public documents', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const noPrivateStartup = watchPrivateStartup(page);
  for (const slug of ['privacy', 'terms', 'imprint']) {
    let english = '';
    for (const locale of ['en', 'de']) {
      const route = `/legal/${slug}?lang=${locale}`;
      const response = await request.get(site(route));
      expect(response.status(), route).toBe(200);
      const html = await response.text();
      expect(html).toContain(`href="${site(`/legal/${slug}`)}"`);
      expect(html).toContain(`<html lang="${locale}" dir="ltr">`);
      expect(html).toMatch(/<main class="legal-document(?:\s|")/);
      await page.goto(site(route), { waitUntil: 'domcontentloaded' });
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      const article = page.locator('.legal-document article');
      const header = page.getByTestId('public-site-header');
      await expect(header).toBeVisible();
      await expect(header.getByRole('link', { name: locale === 'de' ? 'OpenMates Startseite' : 'OpenMates home' })).toHaveAttribute('href', site(`/?lang=${locale}`));
      await expect(header.getByTestId('landing-open-web-app')).toHaveAttribute('href', `${app}/${await header.getAttribute('data-language-mode') === 'manual' ? `?lang=${locale}` : ''}`);
      await expect(header.locator('.workspace-nav, [data-testid^="landing-nav-"]')).toHaveCount(0);
      await expect(header.locator('.wordmark')).toBeVisible();
      const footer = page.getByTestId('site-footer');
      const languagePanel = footer.getByTestId('landing-language-panel');
      await expect(footer.getByTestId('landing-language-button')).toHaveText(locale === 'de' ? 'Deutsch' : 'English');
      await footer.getByTestId('landing-language-button').click();
      await expect(languagePanel.locator('button, a')).toHaveCount(3);
      expect(await languagePanel.locator('a[lang]').evaluateAll((options) => options.map((option) => option.getAttribute('lang')).sort())).toEqual(['de', 'en']);
      await languagePanel.getByRole('link', { name: locale === 'de' ? 'English' : 'Deutsch', exact: true }).click();
      await expect(page).toHaveURL(site(`/legal/${slug}?lang=${locale === 'de' ? 'en' : 'de'}`));
      await page.goto(site(route), { waitUntil: 'domcontentloaded' });
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await page.evaluate(() => document.fonts.ready);
      await expect(article.locator('h1')).toBeVisible();
      for (const width of slug === 'privacy' ? [320, 390, 1440] : [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const layout = await article.evaluate(element => {
          const title = element.querySelector('h1')!;
          const footer = document.querySelector('.site-footer')!;
          return {
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            articleOverflow: element.scrollWidth - element.clientWidth,
            headingOverflow: [...element.querySelectorAll('h1, h2, h3')].map(heading => heading.scrollWidth - heading.clientWidth),
            tableWidths: [...element.querySelectorAll('table')].map(table => table.getBoundingClientRect().width),
            articleWidth: element.getBoundingClientRect().width,
            titleHeight: title.getBoundingClientRect().height,
            titleLineHeight: Number.parseFloat(getComputedStyle(title).lineHeight),
            footerOverflow: footer.scrollWidth - footer.clientWidth,
          };
        });
        expect(layout.pageOverflow, `${route} must fit the viewport at ${width}px`).toBeLessThanOrEqual(1);
        expect(layout.articleOverflow, `${route} must wrap rather than clip legal text at ${width}px`).toBeLessThanOrEqual(1);
        expect(layout.footerOverflow, `${route} footer links must wrap at ${width}px`).toBeLessThanOrEqual(1);
        for (const overflow of layout.headingOverflow) expect(overflow).toBeLessThanOrEqual(1);
        for (const tableWidth of layout.tableWidths) expect(tableWidth).toBeLessThanOrEqual(layout.articleWidth + 1);
        if (width === 390 && locale === 'de' && slug === 'privacy') {
          expect(layout.titleHeight, 'the German privacy title must not strand its ending on a second line').toBeLessThanOrEqual(layout.titleLineHeight + 1);
        }
        if (slug === 'privacy') {
          const providers = article.getByRole('table');
          const fragmentedWords = await providers.evaluate(table => {
            const split: string[] = [];
            for (const cell of table.querySelectorAll('th, td:last-child')) {
              const bounds = cell.getBoundingClientRect();
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
                  const range = document.createRange();
                  range.setStart(node, match.index);
                  range.setEnd(node, match.index + match[0].length);
                  const fragments = [...range.getClientRects()];
                  if (fragments.length > 1 || fragments.some(fragment => fragment.left < bounds.left - 1 || fragment.right > bounds.right + 1)) split.push(match[0]);
                }
              }
            }
            return split;
          });
          expect(fragmentedWords, `provider headings and date words must remain whole inside their columns at ${width}px`).toEqual([]);
          await providers.getByRole('columnheader').first().scrollIntoViewIfNeeded();
          await expect(providers.getByRole('columnheader').last()).toBeInViewport();
          await expect(providers.locator('tbody tr').first().getByRole('cell').last()).toBeInViewport();
          await testInfo.attach(`legal-privacy-${locale}-${width}px-table`, { body: await page.screenshot(), contentType: 'image/png' });
        }
      }
      const body = await article.innerText();
      expect(body.length, `${route} must contain the complete legal document`).toBeGreaterThan(slug === 'imprint' ? 50 : 1_000);
      await expect(article.locator('h2')).not.toHaveCount(0);
      const contents = article.getByTestId('legal-contents').getByRole('link');
      expect(await contents.allTextContents()).toEqual(await article.locator('h2').allTextContents());
      await contents.last().click();
      await expect(article.getByTestId('legal-part').last().locator('h2')).toBeInViewport();
      await testInfo.attach(`legal-${slug}-${locale}-parts`, { body: await page.screenshot(), contentType: 'image/png' });
      if (slug === 'privacy') {
        const providers = article.getByRole('table');
        await expect(providers.getByRole('columnheader')).toHaveCount(4);
        await expect(providers.locator('tbody tr > td:first-child').filter({ hasText: /^AWS Bedrock(?:\s|$)/ })).toHaveCount(1);
        expect(await providers.getByRole('row').count(), 'the complete provider disclosure stays in its accessible table').toBeGreaterThan(10);
      }
      if (slug === 'imprint') {
        await expect(article).toContainText('contact@openmates.org');
        await expect(article.locator('img')).toHaveCount(4);
        for (const image of await article.locator('img').all()) {
          const source = await image.getAttribute('src');
          expect((await request.get(new URL(source!, website).href)).status()).toBe(200);
        }
      }
      if (locale === 'en') english = body;
      else expect(body).not.toBe(english);
      expect(await article.evaluate((element) => getComputedStyle(element).lineHeight)).not.toBe('normal');
      await expect(page.locator('[data-testid="active-chat-container"]')).toHaveCount(0);
    }
  }
  noPrivateStartup();
});


// contract-test: direct surface=gui.web assertions=marketing-landing.language-theme
test('saved dark theme applies in the document head before hydration', async ({ page, request }) => {
  const html = await (await request.get(site('/'))).text();
  expect(html.indexOf("localStorage.getItem('theme_mode')")).toBeGreaterThan(0);
  expect(html.indexOf("localStorage.getItem('theme_mode')")).toBeLessThan(html.indexOf('</head>'));
  await page.addInitScript(() => {
    localStorage.setItem('theme_mode', 'dark');
    const seen: string[] = [];
    (window as Window & { __initialThemeValues?: string[] }).__initialThemeValues = seen;
    new MutationObserver(records => {
      for (const record of records) {
        if (record.oldValue) seen.push(record.oldValue);
        const mode = document.documentElement.dataset.theme;
        if (mode) seen.push(mode);
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-theme'], attributeOldValue: true });
  });
  await page.goto(site('/'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  const themeValues = await page.evaluate(() => (window as Window & { __initialThemeValues?: string[] }).__initialThemeValues ?? []);
  expect(themeValues).toContain('dark');
  expect(themeValues).not.toContain('light');
});

// contract-test: supporting surface=gui.web assertions=newsletter.surface.standalone-confirmation
test('confirmation token waits for an explicit click and reveals Signal only after a successful response', async ({ page, request }) => {
  const token = 'ci-public-confirmation-token';
  const route = `/newsletter/confirm/${token}?lang=de`;
  const response = await request.get(site(route));
  expect(response.status()).toBe(200);
  expect(response.headers()['referrer-policy']).toBe('no-referrer');
  expect(response.headers()['cache-control']).toContain('no-store');
  const html = await response.text();
  expect(html).toContain('noindex');
  let confirmations = 0;
  await page.route(`${api}/v1/newsletter/confirm/${token}`, async (intercepted) => {
    confirmations += 1;
    await intercepted.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': website }, body: JSON.stringify({ success: true }) });
  });
  await page.goto(site(route), { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('newsletter-confirm-button')).toBeVisible();
  await expect(page.getByTestId('newsletter-signal-link')).toHaveCount(0);
  expect(confirmations, 'link previews and page load must not consume the token').toBe(0);
  await page.getByTestId('newsletter-confirm-button').click();
  await expect(page.getByTestId('newsletter-signal-link')).toBeVisible();
  expect(confirmations).toBe(1);
});
