// frontend/packages/ui/src/components/embeds/slides/slideTextFit.ts
/**
 * Keeps slide text inside its box instead of clipping it.
 *
 * Decks from the assistant are already fitted on the server (slides_fit.py); this
 * guard covers what the server could not measure exactly (browser fonts, user
 * edits). It scales the font of one text element down in small steps, to at most
 * MIN_SCALE of its size. If the text still does not fit, the element stops
 * clipping and is marked with data-overflow so the editor can point at it.
 */

const MIN_SCALE = 0.6;
const STEP = 0.05;

function overflows(node: HTMLElement): boolean {
  return node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1;
}

/** Fit the node's text to its box; returns the scale used and whether text still overflows. */
export function fitSlideText(node: HTMLElement): { scale: number; overflow: boolean } {
  node.style.removeProperty('--slide-text-fit');
  node.removeAttribute('data-overflow');
  let scale = 1;
  while (overflows(node) && scale - STEP >= MIN_SCALE - 1e-9) {
    scale = Math.round((scale - STEP) * 100) / 100;
    node.style.setProperty('--slide-text-fit', String(scale));
  }
  const overflow = overflows(node);
  if (overflow) node.setAttribute('data-overflow', 'true');
  return { scale, overflow };
}

/** Svelte action: fit on mount, when the content key changes and when fonts finish loading. */
export function slideTextFit(node: HTMLElement, _key: unknown) {
  let frame = 0;
  const run = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => fitSlideText(node));
  };
  run();
  void document.fonts?.ready.then(run);
  return {
    update() {
      run();
    },
    destroy() {
      cancelAnimationFrame(frame);
    }
  };
}
