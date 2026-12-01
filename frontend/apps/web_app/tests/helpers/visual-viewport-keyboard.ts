import type { Page } from '@playwright/test';

/**
 * Simulated phone keyboard for Playwright: iOS Safari shrinks only the visual
 * viewport when the keyboard opens (the layout viewport and `dvh` stay full
 * height), so the app shell must follow `window.visualViewport`. Chromium has
 * no on-screen keyboard; this overrides `visualViewport.height/offsetTop` and
 * fires its resize/scroll events like Safari does.
 */

/** Install the override before any page script runs; call before `page.goto`. */
export async function installKeyboardViewport(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let height: number | null = null;
    let offsetTop = 0;
    Object.defineProperties(viewport, {
      height: { get: () => height ?? window.innerHeight },
      offsetTop: { get: () => offsetTop },
      scale: { get: () => 1 },
    });
    Object.assign(window, {
      fixtureKeyboardViewport: (nextHeight: number, nextTop: number) => {
        height = nextHeight;
        offsetTop = nextTop;
        viewport.dispatchEvent(new Event('resize'));
        viewport.dispatchEvent(new Event('scroll'));
      },
    });
  });
}

/** Resize the visible viewport as an opening/closing keyboard would. */
export async function setKeyboardViewport(page: Page, height: number, offsetTop = 0): Promise<void> {
  await page.evaluate(
    ([nextHeight, nextTop]) =>
      (window as unknown as { fixtureKeyboardViewport: (h: number, t: number) => void }).fixtureKeyboardViewport(nextHeight, nextTop),
    [height, offsetTop] as const,
  );
}

/** The currently visible band of the page in CSS pixels. */
export async function visibleViewportBand(page: Page): Promise<{ top: number; bottom: number }> {
  return page.evaluate(() => {
    const viewport = window.visualViewport!;
    return { top: viewport.offsetTop, bottom: viewport.offsetTop + viewport.height };
  });
}
