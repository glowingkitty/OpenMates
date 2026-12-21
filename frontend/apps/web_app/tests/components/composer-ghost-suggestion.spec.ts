// playwright-account: not_required reason=isolated_component_preview
import type { Page, TestInfo } from '@playwright/test';
import { test, expect } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

const previewUrl = '/dev/preview/enter_message/MessageInput?theme=light&background=%23dbeafe&width=680&chrome=0&variant=ghostSuggestion';
const tabHint = 'Press Tab to accept suggestion';
const shortSuggestion = 'Could you compare the two approaches for me?';
const oneLineSuggestion = 'How should I adjust the seams?';
const phoneThreeLines = 'How would you adjust the pattern seams or pocket placement so the jacket hangs evenly?';
const desktopTwoLines = 'What adjustments would you recommend for the pattern seams or pocket placement so the jacket still hangs evenly when the pockets are full?';
const desktopThreeLines = `${desktopTwoLines} Could you suggest an order for testing those changes on a sample jacket?`;
const savedLongSuggestion = `${desktopThreeLines} How should I transfer those adjustments to the lining and label the updated pattern pieces? What measurements should I record for the next time I make this jacket?`;

async function openSuggestion(page: Page, suggestion = shortSuggestion, touch = false) {
  const width = touch ? 390 : 680;
  const props = encodeURIComponent(JSON.stringify({ ghostSuggestion: suggestion }));
  await page.goto(`${previewUrl.replace('width=680', `width=${width}`)}&props=${props}`);
  await waitForComponentPreview(page);
  if (touch) {
    // Playwright touch emulation does not open the software keyboard. Model
    // the reduced visible height the app shell publishes when it does.
    await page.evaluate(() => document.documentElement.style.setProperty('--visual-viewport-height', '280px'));
  }
  const editor = page.getByTestId('message-editor').locator('[contenteditable="true"]');
  if (touch) await editor.tap();
  else await editor.click();
  await expect(page.getByTestId('composer-ghost-suggestion')).toHaveText(suggestion);
  return editor;
}

async function checkSuggestionLayout(page: Page, testInfo: TestInfo, touch: boolean) {
  for (const [label, suggestion, lineCount, overflows] of [
    ['one-line', oneLineSuggestion, 1, false],
    ['two-lines', touch ? shortSuggestion : desktopTwoLines, 2, false],
    ['three-lines', touch ? phoneThreeLines : desktopThreeLines, 3, false],
    ['saved-overflow', savedLongSuggestion, 3, true],
  ] as const) {
    await test.step(label, async () => {
      await openSuggestion(page, suggestion, touch);
      const field = page.getByTestId('message-field');
      const copy = page.getByTestId('composer-ghost-copy');
      const actions = page.getByTestId('composer-ghost-actions');
      await expect(actions.getByRole('button', { name: 'Use suggestion' })).toBeVisible();
      await testInfo.attach(`${touch ? 'phone' : 'desktop'}-${label}`, {
        body: await field.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });

      const layout = await copy.evaluate((element) => {
        const text = document.createRange();
        text.selectNodeContents(element);
        const lines = [...text.getClientRects()];
        const content = element.closest('.scrollable-content')!;
        const bounds = element.getBoundingClientRect();
        const visibleLines = lines.filter((line) => line.bottom <= bounds.bottom + 1);
        const style = getComputedStyle(element);
        element.scrollTop = 100;
        return {
          // A single visual line can have multiple rectangles, for example
          // when the browser lays out a trailing space separately.
          lines: new Set(visibleLines.map((line) => Math.round(line.top))).size,
          textBottom: Math.max(...visibleLines.map((line) => line.bottom)),
          concealedText: lines.some((line) => line.bottom > bounds.bottom + 1),
          clamp: style.getPropertyValue('-webkit-line-clamp'),
          copyScrollTop: element.scrollTop,
          contentBottom: content.getBoundingClientRect().bottom,
          scrollHeight: content.scrollHeight,
          clientHeight: content.clientHeight,
        };
      });
      const actionsBox = (await actions.boundingBox())!;
      expect.soft(layout.lines).toBe(lineCount);
      expect.soft(layout.concealedText).toBe(overflows);
      expect.soft(layout.clamp).toBe('3');
      expect.soft(layout.copyScrollTop).toBe(0);
      expect.soft(layout.textBottom).toBeLessThanOrEqual(layout.contentBottom);
      expect.soft(layout.scrollHeight).toBeLessThanOrEqual(layout.clientHeight + 1);
      expect.soft(actionsBox.y - layout.textBottom).toBeGreaterThanOrEqual(4);
      const hint = actions.getByText(tabHint, { exact: true });
      if (touch) await expect.soft(hint).toBeHidden();
      else await expect.soft(hint).toBeVisible();
    });
  }
}

test.describe('Contextual composer suggestion', () => {
  // contract-test: direct surface=gui.web assertions=message-input.suggestion.editable-acceptance,message-input.suggestion.keyboard-ownership
  test('Tab inserts editable text without sending; Shift+Tab keeps normal navigation', async ({ page }) => {
    await page.goto(previewUrl);
    await waitForComponentPreview(page);
    const editor = page.getByTestId('message-editor').locator('.ProseMirror');
    const ghost = page.getByTestId('composer-ghost-suggestion');
    await expect(ghost).toHaveCount(0);
    await expect(editor).toHaveText('');
    await editor.click();
    await expect(ghost).toHaveText('Could you compare the two approaches for me?');
    await expect(page.getByText(tabHint, { exact: true })).toBeVisible();
    await editor.press('Shift+Tab');
    await expect(editor).not.toBeFocused();
    await expect(editor).toHaveText('');
    await editor.click();
    await editor.press('Tab');
    await expect(editor).toContainText('Could you compare the two approaches for me?');
    await expect(ghost).toHaveCount(0);
    await editor.press('End');
    await editor.type(' Please include costs.');
    await expect(editor).toContainText('Please include costs.');
  });

  // contract-test: direct surface=gui.web assertions=message-input.suggestion.editable-acceptance,message-input.suggestion.draft-priority,message-input.actions.visibility
  test('shows the suggestion only in a focused empty composer and preserves minimized drafts', async ({ page }) => {
    await page.goto(previewUrl);
    await waitForComponentPreview(page);
    const field = page.getByTestId('message-field');
    const editor = page.getByTestId('message-editor').locator('.ProseMirror');
    const ghost = page.getByTestId('composer-ghost-suggestion');
    const placeholder = editor.locator('p.is-editor-empty').first();

    await test.step('The minimized empty input retains its normal placeholder', async () => {
      await expect(field).toHaveAttribute('data-focused', 'false');
      await expect(field).toHaveClass(/compact/);
      await expect(field).not.toHaveClass(/has-ghost-suggestion/);
      await expect(ghost).toHaveCount(0);
      await expect(placeholder).toHaveAttribute('data-placeholder', /.+/);
      await expect.poll(() => placeholder.evaluate((element) => getComputedStyle(element, '::before').opacity)).toBe('1');
    });
    await test.step('Opening the empty input reveals a readable suggestion', async () => {
      await editor.click();
      await expect(field).toHaveAttribute('data-focused', 'true');
      await expect(ghost).toBeVisible();
      await expect(editor).toHaveText('');
      const ghostBox = await ghost.boundingBox();
      const fieldBox = await field.boundingBox();
      expect(ghostBox).not.toBeNull();
      expect(fieldBox).not.toBeNull();
      expect(ghostBox!.y).toBeGreaterThanOrEqual(fieldBox!.y);
      expect(ghostBox!.y + ghostBox!.height).toBeLessThanOrEqual(fieldBox!.y + fieldBox!.height);
    });
    await test.step('Clicking outside restores the minimized placeholder', async () => {
      await page.mouse.click(4, 4);
      await expect(field).toHaveAttribute('data-focused', 'false');
      await expect(ghost).toHaveCount(0);
      await expect(field).not.toHaveClass(/has-ghost-suggestion/);
      await expect.poll(() => placeholder.evaluate((element) => getComputedStyle(element, '::before').opacity)).toBe('1');
    });
    await test.step('A user draft wins while focused and while minimized', async () => {
      await editor.click();
      await expect(ghost).toBeVisible();
      await editor.fill('My own next question');
      await expect(ghost).toHaveCount(0);
      await page.mouse.click(4, 4);
      await expect(page.getByTestId('message-draft-summary-text')).toContainText('My own next question');
      await expect(ghost).toHaveCount(0);
      await field.click();
      await expect(editor).toHaveText('My own next question');
      await expect(ghost).toHaveCount(0);
      await editor.fill('');
      await expect(editor).toHaveText('');
      // Typing only hides this turn's suggestion; clearing brings it back.
      await expect(ghost).toBeVisible();
      await editor.press('Tab');
      await expect(editor).toContainText('Could you compare the two approaches for me?');
      await expect(ghost).toHaveCount(0);
    });
  });

  // contract-test: direct surface=gui.web assertions=message-input.suggestion.dismissal,message-input.suggestion.draft-priority
  test('Escape dismisses and typing hides the ghost without creating editor content', async ({ page }) => {
    await page.goto(previewUrl);
    await waitForComponentPreview(page);
    const editor = page.getByTestId('message-editor').locator('.ProseMirror');
    const ghost = page.getByTestId('composer-ghost-suggestion');
    await editor.click();
    await editor.press('Escape');
    await expect(editor).toHaveText('');
    await editor.type('My own question');
    await expect(ghost).toHaveCount(0);
    await expect(editor).toHaveText('My own question');
  });

  // contract-test: direct surface=gui.web assertions=message-input.suggestion.readable-layout,message-input.suggestion.keyboard-ownership
  test('desktop shows up to three lines and cuts saved overflow above its controls', async ({ page }, testInfo) => {
    await checkSuggestionLayout(page, testInfo, false);
  });

  test.describe('Touch interaction', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    // contract-test: direct surface=gui.web assertions=message-input.suggestion.readable-layout,message-input.suggestion.touch-acceptance
    test('phone shows up to three lines and cuts saved overflow above Use suggestion', async ({ page }, testInfo) => {
      await checkSuggestionLayout(page, testInfo, true);
    });

    // contract-test: direct surface=gui.web assertions=message-input.suggestion.keyboard-ownership
    test('phone shows the Tab hint after a hardware key and accepts with Tab', async ({ page }, testInfo) => {
      const editor = await openSuggestion(page, shortSuggestion, true);
      const hint = page.getByText(tabHint, { exact: true });
      await expect(hint).toBeHidden();
      await editor.press('Shift+Tab');
      await expect(editor).not.toBeFocused();
      await editor.tap();
      await expect(hint).toBeVisible();
      await testInfo.attach('phone-hardware-keyboard', {
        body: await page.getByTestId('message-field').screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
      await editor.press('Tab');
      await expect(editor).toHaveText(shortSuggestion);
      await expect(page.getByTestId('composer-ghost-suggestion')).toHaveCount(0);
    });

    // contract-test: direct surface=gui.web assertions=message-input.suggestion.touch-acceptance
    test('Use suggestion inserts an editable draft on touch', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(previewUrl.replace('width=680', 'width=390'));
      await waitForComponentPreview(page);
      const editor = page.getByTestId('message-editor').locator('.ProseMirror');
      await expect(page.getByTestId('composer-ghost-suggestion')).toHaveCount(0);
      await editor.tap();
      await expect(page.getByTestId('composer-ghost-suggestion')).toBeVisible();
      await page.getByTestId('composer-ghost-use').tap();
      await expect(editor).toContainText('Could you compare the two approaches for me?');
      await expect(page.getByTestId('composer-ghost-suggestion')).toHaveCount(0);
    });
  });
});
