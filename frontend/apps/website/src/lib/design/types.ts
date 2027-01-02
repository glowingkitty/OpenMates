import type { ArtName } from './art';

export type EntryKind = 'release' | 'blog' | 'social' | 'press';
export type ListFilter = 'all' | EntryKind;

/** One card in the news list; dates are formatted on the server in Berlin time. */
export interface Entry {
  id: string;
  kind: EntryKind;
  title: string;
  href: string;
  external: boolean;
  art?: ArtName;
  image?: string;
  playable: boolean;
  day: string;
  detail?: string;
  monthKey: string;
  month: string;
  monthYear: string;
  monthShort: string;
}

export interface ArticleHeading { id: string; text: string }

export interface ArticlePart {
  /** Server-rendered publication Markdown; raw HTML in the source is escaped there. */
  html: string;
  features?: ReadonlyArray<{ art: ArtName; title: string; html: string }>;
  after?: string;
}

export interface ArticleView {
  kind: Exclude<EntryKind, 'press'>;
  title: string;
  date: string;
  readTime?: string;
  lead: string;
  parts: ArticlePart[];
  headings: ArticleHeading[];
  signed: boolean;
  art?: ArtName;
  media?: { type: 'image' | 'video'; url: string; poster?: string; alt: string };
  socialLinks: ReadonlyArray<{ label: string; href: string; platform: string }>;
  next: Entry[];
}
