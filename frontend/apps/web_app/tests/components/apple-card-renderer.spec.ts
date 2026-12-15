/*
 * Web reference run of the Apple card renderer
 * (frontend/packages/ui/apple-renderer, shipped as
 * apple/OpenMates/Resources/WebCardRenderer).
 *
 * Loads the committed bundle exactly as the app does (no server, no account),
 * lays out real example-chat replies plus code, diff, many Project files and focus
 * activation replies, and renders every card slot through the web components.
 * Fails on a reply without cards, an empty card, a page error, a network
 * request leaving the bundle, or taps/fullscreen that do not reach the native
 * bridge. Its fixtures.json feeds the Apple parity test
 * (apple/OpenMatesUITests/WebCardRendererParityUITests.swift) through
 * `python3 scripts/build_apple_card_renderer.py --fixtures <fixtures.json>`.
 *
 * Design: docs/architecture/apple/web-card-renderer.md
 */
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// playwright-account: not_required reason=isolated_component_preview
const ROOT = path.resolve(__dirname, '../../../../..');
const UI = path.join(ROOT, 'frontend/packages/ui');
const req = createRequire(path.join(UI, 'package.json'));
const { decode } = req('@toon-format/toon');
const BUNDLE = path.join(ROOT, 'apple/OpenMates/Resources/WebCardRenderer');
const LOCALES = path.join(UI, 'src/i18n/locales');
const REG = fs.readFileSync(path.join(UI, 'src/data/embedRegistry.generated.ts'), 'utf8');
const NORM: Record<string, string> = {};
const mapStart = REG.indexOf('EMBED_TYPE_NORMALIZATION_MAP');
for (const m of REG.slice(mapStart, REG.indexOf('};', mapStart)).matchAll(/"([^"]+)": "([^"]+)"/g)) NORM[m[1]] = m[2];
// Seeds use the frontend type, as the Apple app stores it (EmbedRecord.normalizedType).
const frontType = (t: string) => NORM[t] ?? t;
const WIDTH = 600;

const EX = path.join(UI, 'src/demo_chats/data/example_chats');
const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en.json'), 'utf8'));

function text(key: string): string {
  let v: any = en;
  for (const part of key.split('.')) v = v?.[part];
  return typeof v === 'string' ? v : v?.text ?? key;
}
function embedsOf(file: string): any[] {
  const src = fs.readFileSync(path.join(EX, file), 'utf8');
  const start = src.indexOf('embeds: [');
  const i = src.indexOf('[', start);
  let depth = 0, j = i;
  for (; j < src.length; j++) { if (src[j] === '[') depth++; else if (src[j] === ']' && --depth === 0) break; }
  return new Function('return ' + src.slice(i, j + 1))();
}
function seed(records: any[]) {
  return records.map((r) => {
    let content: any = r.content;
    if (typeof content === 'string') { try { content = decode(content); } catch { content = { text: content }; } }
    // Image URLs of example data that neither renderer may load (only the image
    // proxy is allowed): each engine draws a blocked image differently, so drop them.
    if (content && typeof content === 'object') {
      for (const [k, v] of Object.entries(content)) {
        if (k.endsWith('screenshot_url') && typeof v === 'string' && !v.startsWith('https://preview.openmates.org/')) delete content[k];
      }
    }
    return { embed_id: r.embed_id, type: frontType(r.type), status: content?.status === 'error' ? 'error' : 'finished', content,
      embed_ids: r.embed_ids ?? undefined, app_id: content?.app_id, skill_id: content?.skill_id, file_path: content?.file_path };
  });
}
const focusMarkdown = 'Sure, let me switch into the right mode.\n\n```json\n{"type": "focus_mode_activation", "embed_id": "eeaf9466-5898-4d51-a2e0-1d37e5b60808", "app_id": "politics", "focus_id": "politics-prepare_discussion", "focus_mode_name": "Prepare a political discussion"}\n```\n\nNow tell me more.';

const FENCE = '```';
const patch = ['--- a/src/report.ts', '+++ b/src/report.ts', '@@ -16,6 +16,7 @@', ' const row16 = 16;', ' const row17 = 17;', '-const total = rows.length;', '+const total = rows.length + 1;', '+const label = `Total: ${total}`;', ' const row19 = 19;', ' const row20 = 20;'].join('\n');
function ref(o: object) { return FENCE + 'json\n' + JSON.stringify(o) + '\n' + FENCE; }
const codeIds = ['33333333-3333-4333-8333-333333333331', '33333333-3333-4333-8333-333333333332'];
const codeRefs = { markdown: 'Here is the parser and its test.\n\n' + ref({ type: 'code', embed_id: codeIds[0] }) + '\n\nAnd the test:\n\n' + ref({ type: 'code', embed_id: codeIds[1] }) + '\n\nRun it with pytest.',
  embeds: [
    { embed_id: codeIds[0], type: 'code', content: { type: 'code', language: 'python', filename: 'parser.py', code: 'def parse(line: str) -> dict:\n    key, _, value = line.partition("=")\n    return {key.strip(): value.strip()}\n', line_count: 3, status: 'finished' } },
    { embed_id: codeIds[1], type: 'code', content: { type: 'code', language: 'python', filename: 'test_parser.py', code: 'def test_parse():\n    assert parse("a = 1") == {"a": "1"}\n', line_count: 2, status: 'finished' } },
  ] };
const diffId = '11111111-1111-4111-8111-111111111111';
const diffCase = { markdown: 'I updated the total.\n\n' + ref({ type: 'code', embed_id: diffId, project_path: 'src/report.ts', project_change: 'changed' }) + '\n\nDone.',
  embeds: [{ embed_id: diffId, type: 'code', content: { type: 'code', language: 'diff', filename: 'src/report.ts', code: patch, line_count: 10, status: 'finished' } }] };
const files = ['src/app.ts', 'src/routes.ts', 'src/db.ts', 'src/ui/list.svelte', 'src/ui/item.svelte', 'README.md', 'package.json'];
const folderEmbeds = files.map((f, i) => ({ embed_id: '2222222' + i + '-2222-4222-8222-222222222222', type: 'code', content: { type: 'code', language: f.split('.').pop(), filename: f, code: '// ' + f + '\nexport const value' + i + ' = ' + i + ';\n', line_count: 2, status: 'finished' } }));
const folderCase = { markdown: 'I created the project files.\n\n' + folderEmbeds.map((e, i) => ref({ type: 'code', embed_id: e.embed_id, project_path: files[i], project_change: 'new' })).join('\n\n') + '\n\nAll set.', embeds: folderEmbeds };
const CASES: any[] = [
  { name: 'code-application', file: 'habit-garden-web-application.ts', key: 'example_chats.habit_garden_web_application.message_2' },
  { name: 'web-search', file: 'artemis-ii-mission.ts', key: 'example_chats.artemis_ii_mission.assistant_message_2' },
  { name: 'events', file: 'creativity-drawing-meetups-berlin.ts', key: 'example_chats.creativity_drawing_meetups_berlin.assistant_message_1' },
  { name: 'code-refs', markdown: codeRefs.markdown, rawEmbeds: codeRefs.embeds },
  { name: 'code-diff', markdown: diffCase.markdown, rawEmbeds: diffCase.embeds },
  { name: 'project-folder', markdown: folderCase.markdown, rawEmbeds: folderCase.embeds },
  { name: 'focus-activation', file: 'housing-policy-dinner-discussion.ts', markdown: focusMarkdown },
];


const MIME: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

// contract-test: supporting surface=gui.web assertions=chats.rendering.apple-shared-web-cards
test('Apple card renderer draws every card of the reference replies', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 834, height: 1194 });
  const errors: string[] = [];
  const outside: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // Requests the CSP lets through reach this route: only the bundle and the
  // image proxy cards already use may appear (the proxy is aborted: no network).
  const allowed = new Set(['cards.local', 'preview.openmates.org']);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!allowed.has(url.host)) outside.push(url.host);
    if (url.host !== 'cards.local') return route.abort();
    const p = url.pathname;
    const file = p.startsWith('/i18n/') ? path.join(LOCALES, p.slice(6)) : path.join(BUNDLE, p === '/' ? 'index.html' : p);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, body: fs.readFileSync(file), contentType: MIME[path.extname(file)] ?? 'application/octet-stream' });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __bridge: unknown[]; webkit: unknown };
    w.__bridge = [];
    w.webkit = { messageHandlers: { omCards: { postMessage: (m: unknown) => w.__bridge.push(m) } } };
  });
  const bootStart = Date.now();
  await page.goto('https://cards.local/index.html');
  await page.waitForFunction(() => (window as unknown as { __bridge: { type: string }[] }).__bridge.some((e) => e.type === 'ready'));
  const bootMs = Date.now() - bootStart;
  await page.evaluate(() => (window as any).OMCards.configure({ theme: 'light', locale: 'en' }));

  const fixtures: any[] = [];
  const timings: number[] = [];
  for (const c of CASES) {
    const markdown = c.markdown ?? text(c.key!);
    const seeds = seed(c.rawEmbeds ?? embedsOf(c.file));
    const layout = await page.evaluate((r) => (window as any).OMCards.layout(r),
      { messageId: c.name, markdown, role: 'assistant', chatId: 'example-chat', embeds: seeds });
    expect(layout.slots.length, `${c.name} has cards`).toBeGreaterThan(0);
    const used = new Set<string>(layout.slots.flatMap((s: any) => s.embedIds));
    for (const s of seeds) if (used.has(s.embed_id)) for (const child of s.embed_ids ?? []) used.add(child);
    const fixture: any = { name: c.name, markdown, embeds: seeds.filter((s: any) => used.has(s.embed_id)), expected: [] };
    fixtures.push(fixture);
    for (const [n, slot] of layout.slots.entries()) {
      const start = Date.now();
      const res = await page.evaluate((r) => (window as any).OMCards.render(r), { requestId: `${c.name}-${n}`, messageId: c.name, slotId: slot.slotId, width: WIDTH });
      timings.push(Date.now() - start);
      expect(res.empty, `${c.name}[${n}] is not empty`).toBe(false);
      expect(res.height, `${c.name}[${n}] has a height`).toBeGreaterThan(20);
      await testInfo.attach(`${c.name}-${n}`, { body: await page.locator('#card-stage').screenshot(), contentType: 'image/png' });
      fixture.expected.push({ embedType: slot.embedType, embedIds: slot.embedIds, text: res.text, height: res.height, contentWidth: res.contentWidth });
    }
  }

  // Taps run the web's own handlers and reach the native bridge.
  const folder = fixtures.find((f) => f.name === 'project-folder');
  const folderLayout = await page.evaluate((r) => (window as any).OMCards.layout(r),
    { messageId: 'project-folder', markdown: folder.markdown, role: 'assistant', chatId: 'example-chat', embeds: folder.embeds });
  await page.evaluate(() => { (window as any).__bridge.length = 0; });
  const tap = await page.evaluate((r) => (window as any).OMCards.tap(r),
    { requestId: 'tap', messageId: 'project-folder', slotId: folderLayout.slots[0].slotId, width: WIDTH, x: 275, y: 70 });
  expect(tap.hit).toBe(true);
  const events = await page.evaluate(() => (window as any).__bridge);
  // The first card's expand button opens that file.
  expect(events.some((e: any) => e.type === 'openFullscreen' && e.embedType === 'code-code' && folder.embeds.some((x: any) => x.embed_id === e.embedId))).toBe(true);

  // A tap on the first search card of a search group opens that search.
  const searchFixture = fixtures.find((f) => f.name === 'web-search');
  const searchLayout = await page.evaluate((r) => (window as any).OMCards.layout(r),
    { messageId: 'web-search', markdown: searchFixture.markdown, role: 'assistant', chatId: 'example-chat', embeds: searchFixture.embeds });
  await page.evaluate(() => { (window as any).__bridge.length = 0; });
  const searchTap = await page.evaluate((r) => (window as any).OMCards.tap(r),
    { requestId: 'tap-search', messageId: 'web-search', slotId: searchLayout.slots[0].slotId, width: WIDTH, x: 120, y: 120 });
  const searchEvents = await page.evaluate(() => (window as any).__bridge);
  expect(searchTap.hit).toBe(true);
  expect(searchEvents.some((e: any) => e.type === 'openFullscreen' && e.embedId === 'fa3654bf-3653-436c-9077-2a2f41816f0c')).toBe(true);

  // Fullscreen mounts the web fullscreen component for a diff.
  const diff = fixtures.find((f) => f.name === 'code-diff');
  const opened = await page.evaluate((e) => (window as any).OMCards.openFullscreen({ embed: e[0], related: e, chatId: 'example-chat' }), diff.embeds);
  expect(opened.mounted).toBe(true);
  await expect(page.locator('#fullscreen-stage')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await testInfo.attach('fullscreen-diff', { body: await page.screenshot(), contentType: 'image/png' });
  await page.evaluate(() => (window as any).OMCards.closeFullscreen());

  // A search result fullscreen (what the app opens through the web): the
  // follow-up composer stays native, so the renderer hides the web one.
  const search = fixtures.find((f) => f.name === 'web-search');
  const parent = search.embeds.find((e: any) => e.type === 'app-skill-use' && e.app_id === 'web');
  const searchOpened = await page.evaluate((r) => (window as any).OMCards.openFullscreen(r),
    { embed: parent, related: search.embeds.filter((e: any) => (parent.embed_ids ?? []).includes(e.embed_id)), chatId: 'example-chat' });
  expect(searchOpened.mounted).toBe(true);
  await expect(page.locator('#fullscreen-stage')).toBeVisible();
  await expect(page.locator('#fullscreen-stage [data-testid="embed-followup-composer"]')).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  for (const id of ['embed-report-issue-button', 'search-template-save-search', 'search-template-create-workflow']) {
    await expect(page.locator(`[data-testid="${id}"]`), `${id} needs the account and stays native`).toBeHidden();
  }
  await testInfo.attach('fullscreen-web-search', { body: await page.screenshot(), contentType: 'image/png' });
  await page.evaluate(() => (window as any).OMCards.closeFullscreen());

  timings.sort((a, b) => a - b);
  const summary = { bootMs, medianRenderMs: timings[Math.floor(timings.length / 2)], p95RenderMs: timings[Math.floor(timings.length * 0.95)] };
  await testInfo.attach('timings.json', { body: JSON.stringify(summary), contentType: 'application/json' });
  await testInfo.attach('fixtures.json', { body: JSON.stringify({ width: WIDTH, theme: 'light', cases: fixtures }), contentType: 'application/json' });
  expect(errors, 'no page errors').toEqual([]);
  expect([...new Set(outside)], 'no request outside the bundle and the image proxy').toEqual([]);
});
