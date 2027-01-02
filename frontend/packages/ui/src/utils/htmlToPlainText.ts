// frontend/packages/ui/src/utils/htmlToPlainText.ts
// Reads the visible text out of a piece of HTML.

/** The text of the HTML without any tags; plain text comes back unchanged. */
export function htmlToPlainText(html: string): string {
  if (!html) return '';
  // Server-side rendering has no DOM parser.
  if (typeof DOMParser === 'undefined') return html.replace(/<[^>]+>/g, '');
  return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
}
