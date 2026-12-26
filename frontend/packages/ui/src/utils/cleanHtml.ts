// frontend/packages/ui/src/utils/cleanHtml.ts
// Shared helpers that prepare card and icon markup for display.

import DOMPurify, { type Config } from 'dompurify';

// Local previews of uploads use blob: addresses, which the default list leaves out.
const CONTENT_CONFIG: Config = {
  ADD_ATTR: ['target'],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  FORBID_TAGS: ['form', 'input', 'textarea', 'select'],
};

const SVG_CONFIG: Config = { USE_PROFILES: { svg: true, svgFilters: true } };

/** Markup for display. */
export function cleanHtml(html: string): string {
  // Server-side rendering has no DOM to clean with, so only the text is kept.
  if (typeof window === 'undefined') return html.replace(/<[^>]*>?/g, '');
  return DOMPurify.sanitize(html, { ...CONTENT_CONFIG, RETURN_TRUSTED_TYPE: false }) as string;
}

/** An SVG drawing for display. */
export function cleanSvg(svg: string): string {
  if (typeof window === 'undefined') return '';
  return DOMPurify.sanitize(svg, { ...SVG_CONFIG, RETURN_TRUSTED_TYPE: false }) as string;
}

/**
 * Shows an HTML template filled with chat values in the element. Pictures marked
 * with `data-hide-on-error` disappear when they cannot be loaded.
 */
export function setCleanHtml(element: HTMLElement, html: string): void {
  element.innerHTML = cleanHtml(html);
  for (const image of element.querySelectorAll<HTMLImageElement>('img[data-hide-on-error]')) {
    image.addEventListener('error', () => { image.style.display = 'none'; }, { once: true });
  }
}
