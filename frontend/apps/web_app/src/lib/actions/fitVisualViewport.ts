import { isDesktop } from '@repo/ui/utils/platform';

/**
 * Keep the fixed app shell inside the area left visible by a mobile keyboard.
 * Also exposes the visible height as `--visual-viewport-height` so descendants
 * (the composer) can cap their own height; iOS `dvh` ignores the keyboard.
 */
export function fitVisualViewport(node: HTMLElement) {
  const viewport = window.visualViewport;
  const nativeShell = document.documentElement.hasAttribute('data-native-shell');
  if (!viewport || (!nativeShell && isDesktop())) return;

  let frame: number | undefined;
  const original = { top: node.style.top, height: node.style.height, bottom: node.style.bottom };
  const update = () => {
    frame = undefined;
    // Pinch zoom is user-owned; retain the layout established before zooming.
    if (Math.abs(viewport.scale - 1) > 0.01 || viewport.height <= 0) return;
    let top = viewport.offsetTop;
    let height = viewport.height;
    if (nativeShell) {
      // The transformed body is the fixed-position containing block in WKWebView.
      // Intersect its safe area with the visual viewport, then use body coordinates.
      const body = document.body.getBoundingClientRect();
      const visibleTop = Math.max(body.top, viewport.offsetTop);
      const visibleBottom = Math.min(body.bottom, viewport.offsetTop + viewport.height);
      top = visibleTop - body.top;
      height = Math.max(0, visibleBottom - visibleTop);
    }
    node.style.top = `${top}px`;
    node.style.height = `${height}px`;
    node.style.bottom = 'auto';
    node.style.setProperty('--visual-viewport-height', `${height}px`);
  };
  const schedule = () => {
    if (frame === undefined) frame = requestAnimationFrame(update);
  };
  update();
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('pageshow', schedule);

  return {
    destroy() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pageshow', schedule);
      Object.assign(node.style, original);
      node.style.removeProperty('--visual-viewport-height');
    },
  };
}
