/**
 * Turns the shared publication records into what the website design shows: one dated list of
 * releases, posts, social posts and press mentions, and one article.
 * Nothing is written here: every title, date, text and link comes from the record itself.
 */
import type { NewsroomItem } from '@repo/public-site/components/newsroom/types';
import type { PublicPublicationPageData } from '@repo/public-site/publications/types';
import type { ArtName } from '$lib/design/art';
import type { ArticleHeading, ArticlePart, ArticleView, Entry, EntryKind } from '$lib/design/types';

type Language = 'en' | 'de';

/** Drawn covers of the approved design, for records whose own picture is missing or a portrait. */
const COVERS: Record<string, ArtName> = {
  'news-referral-feature-launch': 'invite',
  'news-introducing-openmates-v011': 'v11',
  'news-introducing-openmates-v010': 'v10',
  'blog-build-with-ai-openmates-rest-api-cli-sdk': 'api',
  'social-ai-builders-berlin': 's1',
  'social-workflow-automation': 's2',
  'social-september-events': 's3',
  'social-berlin-meetup': 's4',
};
/** Our own copy of the poster, so the list never loads a picture from the video host. */
const LOCAL_POSTERS: Record<string, string> = {
  'news-introducing-openmates-v09': '/publications/previews/introducing-openmates-v09.jpg',
};
const OUTLETS: Record<string, string> = {
  'coverage-builders-berlin-founder-interview': 'Builders: Berlin Podcast',
  'coverage-zdf-privacy-alternatives': 'ZDFheute',
};
/** Illustrations belonging to the first six v0.11 features, in the order of that release. */
const FEATURE_ART: Record<string, readonly ArtName[]> = {
  'news-introducing-openmates-v011': ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'],
};
const LEADING_SYMBOLS = /^(?:[\p{Extended_Pictographic}️‍]+\s*)+/u;
const TITLE_WORDS_IN_ID = 7;

function dates(iso: string, language: Language) {
  const at = new Date(iso);
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-US', { ...options, timeZone: 'Europe/Berlin' }).format(at);
  return {
    day: format({ month: 'short', day: 'numeric' }),
    monthKey: new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone: 'Europe/Berlin' }).format(at),
    month: format({ month: 'long' }),
    monthYear: format({ month: 'long', year: 'numeric' }),
    monthShort: format({ month: 'short', year: 'numeric' }),
  };
}

function toEntry(item: NewsroomItem, href: string, language: Language): Entry {
  if (!item.publishedAt) throw new Error(`Publication ${item.id} has no publication date`);
  const kind: EntryKind = item.kind === 'coverage' ? 'press' : item.kind === 'update' ? 'release' : item.kind;
  const outlet = OUTLETS[item.id] ?? item.author;
  const art = COVERS[item.id];
  const video = item.media?.type === 'video' || /^https:\/\/(?:www\.)?youtube\.com\//.test(href);
  return {
    id: item.id,
    kind,
    title: kind === 'press' ? item.title.split(' | ')[0] : item.title,
    href,
    external: kind === 'press',
    art,
    image: art ? undefined : LOCAL_POSTERS[item.id] ?? item.media?.posterUrl ?? (item.media?.type === 'image' ? item.media.url : undefined),
    playable: video,
    detail: kind === 'press' ? (language === 'de' ? `${outlet}, auf ${item.language}` : `${outlet}, in ${item.language}`) : item.readTime,
    ...dates(item.publishedAt, language),
  };
}

export function listEntries(data: PublicPublicationPageData): Entry[] {
  const { surface, linksById, locale } = data;
  return [...surface.newsItems, ...surface.blogItems, ...surface.socialItems, ...surface.coverageItems]
    .sort((a, b) => Date.parse(b.publishedAt ?? '') - Date.parse(a.publishedAt ?? ''))
    .map((item) => toEntry(item, linksById[item.id], locale));
}

const plain = (html: string) => html.replace(/<[^>]+>/g, '')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#039;', "'").replaceAll('&#39;', "'").replaceAll('&amp;', '&');

function headingId(text: string, used: Set<string>): string {
  const base = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replaceAll('ß', 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').split('-').slice(0, TITLE_WORDS_IN_ID).join('-') || 'part';
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  used.add(id);
  return id;
}

/** Picture paragraphs followed by one line in italics become a figure with its caption. */
const withFigures = (html: string) => html.replace(
  /<p>((?:<a [^>]*>)?<img [^>]*>(?:<\/a>)?)<\/p>(?:\s*<p><em>([\s\S]*?)<\/em><\/p>)?/g,
  (_match, image: string, caption?: string) => `<figure>${image.replace('<img ', '<img loading="lazy" decoding="async" ')}${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure>`,
);

/** Splits the features of a release (h3 sections) from the text before them. */
function withFeatures(html: string, artwork: readonly ArtName[] | undefined): ArticlePart {
  if (!artwork) return { html };
  const [before, ...sections] = html.split(/(?=<h3>)/);
  if (sections.length < artwork.length) return { html };
  const features = artwork.map((art, index) => {
    const section = sections[index];
    const end = section.indexOf('</h3>');
    return { art, title: plain(section.slice(4, end)), html: section.slice(end + 5).trim() };
  });
  // The remaining short section reads as a closing sentence below the pictures.
  return { html: before, features, after: sections.slice(artwork.length).join('').replace(/<h3>[\s\S]*?<\/h3>/g, '') };
}

export function articleView(data: PublicPublicationPageData, appBaseUrl: string): ArticleView | null {
  const { surface, view } = data;
  if (view !== 'release' && view !== 'blog-post' && view !== 'social-post') return null;
  const kind = view === 'release' ? 'release' : view === 'blog-post' ? 'blog' : 'social';
  const item = (kind === 'release' ? surface.newsItems : kind === 'blog' ? surface.blogItems : surface.socialItems)[0];
  const content = kind === 'release' ? surface.releaseArticle : surface.blogArticle;
  const entries = listEntries(data).filter((entry) => entry.id !== item.id);
  const own = entries.filter((entry) => entry.kind === kind);
  const versions = entries.filter((entry) => entry.kind === 'release' && entry.id.includes('introducing'));
  const next = (kind === 'blog' ? [...own, ...versions] : own).slice(0, 2);
  const base = {
    kind, title: item.title, date: item.publishedLabel, readTime: item.readTime, art: kind === 'social' ? undefined : COVERS[item.id],
    media: item.media && { type: item.media.type, url: item.media.url, poster: LOCAL_POSTERS[item.id] ?? item.media.posterUrl, alt: item.media.alt },
    socialLinks: (item.socialLinks ?? []).map(({ label, href, platform }) => ({ label, href, platform: platform[0].toUpperCase() + platform.slice(1) })),
    next,
  } satisfies Partial<ArticleView>;
  if (kind === 'social') {
    return { ...base, lead: item.bodyText ?? item.excerpt, parts: [], headings: [], signed: false };
  }

  let html = withFigures(content.bodyHtml ?? '').replaceAll('href="#settings/', `href="${appBaseUrl}/#settings/`);
  let lead = content.intro;
  let signed = false;
  if (kind === 'release') {
    html = html.replace(/^\s*<p>(?:Hey there|Hallo),<\/p>\s*/, '')
      .replace(/<p>(?:Greetings|Liebe Grüße),<\/p>\s*<p>Marco\s*(?:<br\s*\/?>)?\s*Creator of OpenMates<\/p>\s*$/, () => { signed = true; return ''; })
      .replace(/^\s*<p>([\s\S]*?)<\/p>/, (whole, first: string) => { if (/<a /.test(first)) return whole; lead = plain(first); return ''; })
      .replaceAll('<h2>', '<h3>').replaceAll('</h2>', '</h3>').replaceAll('<h1>', '<h2>').replaceAll('</h1>', '</h2>')
      .replace(/<h([23])>([\s\S]*?)<\/h\1>/g, (_match, level: string, text: string) => `<h${level}>${text.replace(/^\d+\.\s+/, '').replace(LEADING_SYMBOLS, '')}</h${level}>`);
  }
  // The v0.9 record repeats its title as its description.
  if (lead === item.title) lead = '';
  const used = new Set(['press', 'more']);
  const headings: ArticleHeading[] = [];
  html = html.replace(/<h2>([\s\S]*?)<\/h2>/g, (_match, text: string) => {
    const id = headingId(plain(text), used);
    headings.push({ id, text: plain(text) });
    return `<h2 id="${id}">${text}</h2>`;
  });
  const parts = html.split(/(?=<h2 )/).filter((part) => part.trim())
    .map((part) => withFeatures(part, (part.match(/<h3>/g)?.length ?? 0) > 0 ? FEATURE_ART[item.id] : undefined));
  return { ...base, lead, parts, headings, signed };
}
