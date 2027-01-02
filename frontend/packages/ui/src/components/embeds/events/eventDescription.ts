/**
 * An event's description as Markdown. Providers deliver Markdown, plain text or HTML; HTML is
 * sanitized before it is converted, and MarkdownContent sanitizes once more when it renders.
 */
const HTML = /<\/?(?:p|br|div|ul|ol|li|strong|b|em|i|a|h[1-6])(?:\s|>)/i;

function htmlToMarkdown(safeHtml: string): string {
  const doc = new DOMParser().parseFromString(safeHtml, 'text/html');
  const escapeText = (value: string) => value.replace(/([\\`*_[\]<>])/g, '\\$1');
  const convert = (node: Node, depth = 0): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent || '');
    if (!(node instanceof Element)) return '';
    const content = () => Array.from(node.childNodes).map(child => convert(child, depth)).join('');
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    if (tag === 'strong' || tag === 'b') return `**${content()}**`;
    if (tag === 'em' || tag === 'i') return `*${content()}*`;
    if (tag === 'a') { const href = node.getAttribute('href'); return href ? `[${content()}](<${href.replace(/>/g, '%3E')}>)` : content(); }
    if (tag === 'ul' || tag === 'ol') return '\n' + Array.from(node.children).filter(child => child.tagName === 'LI').map((child, index) => `${'  '.repeat(depth)}${tag === 'ol' ? `${index + 1}.` : '-'} ${Array.from(child.childNodes).map(item => convert(item, depth + 1)).join('').trim()}`).join('\n') + '\n';
    if (tag === 'p' || tag === 'div' || /^h[1-6]$/.test(tag)) return `\n\n${content()}\n\n`;
    if (tag === 'blockquote') return `\n\n> ${content().trim().replace(/\n/g, '\n> ')}\n\n`;
    return content();
  };
  return Array.from(doc.body.childNodes).map(node => convert(node)).join('').replace(/\n{3,}/g, '\n\n').trim();
}

export const isHtmlDescription = (description: string): boolean => HTML.test(description);

export async function eventDescriptionMarkdown(description: string): Promise<string> {
  if (!isHtmlDescription(description)) return description;
  try {
    const { default: purifier } = await import('dompurify');
    return htmlToMarkdown(purifier.sanitize(description, { ALLOWED_TAGS: ['p', 'div', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'a', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'], ALLOWED_ATTR: ['href', 'title'] }));
  } catch {
    return description.replace(/<[^>]*>/g, '');
  }
}
