// playwright-account: not_required reason=isolated_component_preview
/**
 * Owner review set (6 Dec) for the agentic coding look: every visual change not yet approved, as
 * before/after /dev/preview pages with realistic data, plus the proposed use of the Projects
 * workspace folder preview for replies with more than 5 files. Each page is screenshotted for review.
 */
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// CI warm-up visits the first preview route named here; it must be a component page, not the compare page.
const WARMUP_ROUTE = '/dev/preview/projects/ProjectFolderPreview';

const url = (path: string, variant?: string) => {
  const query = new URLSearchParams({ theme: 'light', width: '1280', chrome: '0' });
  if (variant) query.set('variant', variant);
  return `/dev/preview/${path}?${query}`;
};

const pages: { name: string; path: string; variant?: string; visible: string }[] = [
  { name: 'folder-workspace-today', path: 'projects/ProjectFolderPreview', visible: 'src' },
  { name: 'folder-chat-reply-proposal', path: 'projects/ProjectFolderPreview', variant: 'chatReplyProposal', visible: 'Workout log' },
  { name: 'diff-card-before', path: 'embeds/code/CodeEmbedPreview', variant: 'diffCardBefore', visible: 'const row17 = 17;' },
  { name: 'diff-card-after', path: 'embeds/code/CodeEmbedPreview', variant: 'diffCard', visible: 'const row17 = 17;' },
  { name: 'diff-fullscreen-before', path: 'embeds/code/CodeEmbedFullscreen', variant: 'diffBeforeRawText', visible: 'const row17 = 17;' },
  { name: 'diff-fullscreen-after', path: 'embeds/code/CodeEmbedFullscreen', variant: 'diffFullFile', visible: 'const row30 = 30;' },
  { name: 'open-in-project-before', path: 'embeds/code/CodeEmbedFullscreen', variant: 'chatProjectFileBefore', visible: 'searchQuery' },
  { name: 'open-in-project-after', path: 'embeds/code/CodeEmbedFullscreen', variant: 'chatProjectFile', visible: 'searchQuery' },
  { name: 'activity-row-project-focus', path: 'AssistantActivityGroup', variant: 'projectCodingReply', visible: 'Workout log' },
];

for (const item of pages) {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card,projects.agentic.files-as-code-embeds,projects.agentic.card-opens-project-file,projects.agentic.focus-visible-and-project-link
  test(`owner review: ${item.name}`, async ({ page }, info) => {
    await page.goto(url(item.path, item.variant));
    await waitForComponentPreview(page);
    await expect(page.getByText(item.visible).first()).toBeVisible();
    await info.attach(item.name, { body: await page.screenshot(), contentType: 'image/png' });
  });
}

// contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
test('the workspace folder tile lists up to 5 entries', async ({ page }) => {
  await page.goto(`${WARMUP_ROUTE}?chrome=0&theme=light&width=1280`);
  await waitForComponentPreview(page);
  await expect(page.getByTestId('project-folder-child')).toHaveCount(4);
  await expect(page.getByText(/more files & folders/)).toHaveCount(0);
});

// contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
test('folder tile with more than 5 entries shows 5 and the "+ N more" line inside the card', async ({ page }, info) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  await page.goto('/dev/preview/projects/ProjectFolderPreview?chrome=0&theme=light&width=600&variant=chatReplyProposal');
  await waitForComponentPreview(page);
  await expect(page.getByTestId('project-folder-child')).toHaveCount(5);
  await expect(page.getByText('+ 2 more files & folders')).toBeVisible();
  const inside = await page.getByTestId('embed-preview').evaluate((card) => {
    const box = card.getBoundingClientRect();
    const more = card.querySelector('.folder-more-row')?.getBoundingClientRect();
    return !!more && more.bottom <= box.bottom;
  });
  expect(inside).toBe(true);
  await info.attach('folder-five-rows', { body: await page.getByTestId('embed-preview').screenshot(), contentType: 'image/png' });
});

// Owner review 6 Dec 12:09 (receipt ad308c800f611f0c), item 1: the edit card's lines run nearly to the card edges and are cut off there.
// contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
test('edit card: code uses the card width and long lines are cut off, not wrapped or scrolled', async ({ page }, info) => {
  await page.goto(url('embeds/code/CodeEmbedPreview', 'diffCard'));
  await waitForComponentPreview(page);
  const view = page.getByTestId('code-preview-diff');
  const geometry = await view.evaluate((element) => {
    const card = element.closest('[data-testid="embed-preview"]')!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const row = element.querySelector('.diff-line')!.getBoundingClientRect();
    return { left: box.left - card.left, right: card.right - box.right, overflow: getComputedStyle(element).overflowX, rowHeight: row.height, wider: element.scrollWidth > element.clientWidth };
  });
  expect(geometry.left).toBeLessThanOrEqual(6);
  expect(geometry.right).toBeLessThanOrEqual(6);
  expect(geometry.overflow).toBe('hidden');
  expect(geometry.wider, 'the long line runs past the card edge (cut off)').toBe(true);
  await info.attach('edit-card-full-width', { body: await page.getByTestId('embed-preview').screenshot(), contentType: 'image/png' });
});

// Item 2: no wrapping, horizontal scroll, changed lines around the vertical center, readable `${total}`.
// contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
test('fullscreen diff: opens centered on the change, lines scroll sideways, ${total} is readable', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(url('embeds/code/CodeEmbedFullscreen', 'diffFullFile'));
  await waitForComponentPreview(page);
  const view = page.getByTestId('code-fullscreen-diff');
  await expect(view.locator('[data-kind="added"]').first()).toBeVisible();
  await expect.poll(async () => view.evaluate((element) => {
    let scroller: HTMLElement | null = element as HTMLElement;
    while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
    const chain = () => { const out: string[] = []; for (let n: HTMLElement | null = element as HTMLElement; n && out.length < 8; n = n.parentElement) {
      const cs = getComputedStyle(n); out.push(`${n.className.toString().split(' ')[0] || n.tagName}:${cs.overflowY}:${n.scrollHeight}/${n.clientHeight}@${n.scrollTop}`); } return out.join(' > '); };
    if (!scroller) return `no scroller ${chain()}`;
    const area = scroller.getBoundingClientRect();
    const changed = [...element.querySelectorAll('[data-kind="added"], [data-kind="removed"]')].map((row) => row.getBoundingClientRect());
    const middle = (changed[0].top + changed[changed.length - 1].bottom) / 2;
    return Math.abs(middle - (area.top + area.height / 2)) < area.height * 0.15 ? 'centered' : `off by ${Math.round(middle - (area.top + area.height / 2))}px; ${chain()}`;
  }), { timeout: 10_000 }).toBe('centered');
  const style = await view.evaluate((element) => {
    const text = element.querySelector('.diff-text')!;
    const subst = element.querySelector('.hljs-subst');
    return { whiteSpace: getComputedStyle(text).whiteSpace, overflowX: getComputedStyle(element).overflowX,
      subst: subst ? getComputedStyle(subst).color : null, primary: getComputedStyle(text).color };
  });
  expect(style.whiteSpace).toBe('pre');
  expect(style.overflowX).toBe('auto');
  expect(style.subst, '${total} renders in the primary text color').toBe(style.primary);
  await info.attach('fullscreen-diff-centered', { body: await page.screenshot(), contentType: 'image/png' });
});

// Item 4 (receipt f8441faad9374e82): a focus-mode activation says "focus mode", with the ‘…’ quotes of the memory label.
// contract-test: supporting surface=gui.web assertions=projects.agentic.focus-visible-and-project-link
test('activity row: Activated ‘Workout log’ focus mode', async ({ page }, info) => {
  await page.goto(url('AssistantActivityGroup', 'projectCodingReply'));
  await waitForComponentPreview(page);
  await expect(page.getByText(/Activated ‘Workout log’ focus mode/).first()).toBeVisible();
  await expect(page.getByText(/Loaded ‘Flowchart’ memory/).first()).toBeVisible();
  await info.attach('activity-row-focus-mode', { body: await page.screenshot(), contentType: 'image/png' });
});

// Item 3 (approved 6 Dec, receipt 6f8cc5bbfe8b1854): round "Open in Project" header button, More entry on narrow screens.
// contract-test: supporting surface=gui.web assertions=projects.agentic.card-opens-project-file
for (const [name, width] of [['wide', 900], ['narrow', 390]] as const) {
  test(`Open in Project sits in the fullscreen header (${name})`, async ({ page }, info) => {
    await page.setViewportSize({ width: width + 64, height: 640 });
    const query = new URLSearchParams({ theme: 'light', width: String(width), chrome: '0', variant: 'chatProjectFile' });
    await page.goto(`/dev/preview/embeds/code/CodeEmbedFullscreen?${query}`);
    await waitForComponentPreview(page);
    const bar = page.getByTestId('embed-top-bar');
    // Screenshot only after the opening scale-in has settled at the top of the frame.
    await expect.poll(async () => Math.round((await bar.boundingBox())?.y ?? -1), { timeout: 10_000 }).toBeLessThan(20);
    if (name === 'wide') {
      await expect(bar.getByTestId('embed-open-in-project')).toBeVisible();
      await expect(bar.getByTestId('embed-open-in-project')).toHaveAccessibleName('Open in Project');
    } else {
      await expect(bar.getByTestId('embed-open-in-project')).toHaveCount(0);
    }
    const gap = await page.evaluate(() => {
      const header = document.querySelector('[data-testid="embed-top-bar"]')!.getBoundingClientRect();
      const line = document.querySelector('[data-testid="code-fullscreen-code"] .code-line')!.getBoundingClientRect();
      return line.top - header.bottom;
    });
    expect(gap, 'first code line sits right below the header').toBeLessThan(16);
    await info.attach(`open-in-project-${name}`, { body: await page.screenshot(), contentType: 'image/png' });
    if (name === 'narrow') {
      await bar.getByRole('button', { name: 'More', exact: true }).click();
      const entry = bar.getByTestId('embed-more-menu').getByTestId('embed-open-in-project');
      await expect(entry).toBeVisible();
      await expect(entry).toContainText('Open in Project');
      await info.attach('open-in-project-narrow-more-menu', { body: await page.screenshot(), contentType: 'image/png' });
    }
  });
}

// Folder tile in replies (owner, 6 Dec 18:11, receipt 6f8cc5bbfe8b1854): more than 5 Project files show as the Projects folder tile.
const chatMessageUrl = (variant: string) =>
  `/dev/preview/ChatMessage?${new URLSearchParams({ variant, theme: 'light', width: '900', chrome: '0' })}`;

// contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
test('a reply with 7 Project files shows the Projects folder tile', async ({ page }, info) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(chatMessageUrl('projectCodingReplyManyFiles'));
  await waitForComponentPreview(page);
  const tile = page.getByTestId('chat-reply-project-folder');
  await expect(tile).toBeVisible({ timeout: 15_000 });
  await expect(tile).toContainText('Workout log');
  await expect(tile).toContainText('7 files');
  await expect(tile.getByTestId('project-folder-child')).toHaveCount(5);
  await expect(tile.getByTestId('project-folder-child').nth(2)).toContainText('src');
  await expect(tile).toContainText('+ 1 more files & folders');
  const moreInside = await tile.getByTestId('embed-preview').evaluate((card) => {
    const more = card.querySelector('.folder-more-row')?.getBoundingClientRect();
    return !!more && more.bottom <= card.getBoundingClientRect().bottom;
  });
  expect(moreInside, '"+ 1 more" sits inside the card').toBe(true);
  await expect(page.getByTestId('code-preview-code')).toHaveCount(0);
  await info.attach('reply-7-files-folder-tile', { body: await page.screenshot(), contentType: 'image/png' });
  // The chat page may act on the deep link right away, so record every hash the click sets.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seenHashes: string[] }).seenHashes = seen;
    window.addEventListener('hashchange', () => seen.push(window.location.hash));
  });
  // In a chat reply, result cards open through their expand button (like the code cards).
  await tile.getByTestId('result-preview-expand').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { seenHashes: string[] }).seenHashes))
    .toContain('#project-id=preview-workout-log');
});

// contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
test('a reply with 3 Project files keeps its code cards', async ({ page }, info) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(chatMessageUrl('projectCodingReplyFewFiles'));
  await waitForComponentPreview(page);
  await expect(page.getByText('const app = () => weeklyTotals').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('chat-reply-project-folder')).toHaveCount(0);
  await info.attach('reply-3-files-code-cards', { body: await page.screenshot(), contentType: 'image/png' });
});
