import type { PageServerLoad } from './$types';
import { loadPublicationPage } from '@repo/public-site/publications/publications';
import type { PublicPublicationLocale, PublicPublicationSection } from '@repo/public-site/publications/types';
import type { ListFilter } from '$lib/design/types';
import { appOrigin, newsletterApiOrigin } from '$lib/server/origins';
import { articleView, listEntries } from '$lib/server/publicationView';

const FILTERS: readonly ListFilter[] = ['release', 'blog', 'social', 'press'];

export const load: PageServerLoad = ({ params, locals, setHeaders, url }) => {
  const publication = loadPublicationPage({ locale: (params.locale === 'de' ? 'de' : 'en') as PublicPublicationLocale, section: params.section as PublicPublicationSection, slug: params.slug ?? null, url });
  setHeaders({ 'Cache-Control': 'private, no-store', Vary: 'Accept-Language, Cookie' });
  const appBaseUrl = appOrigin(url);
  const article = articleView(publication, appBaseUrl);
  const requested = publication.section === 'blog' ? 'blog' : url.searchParams.get('show');
  // The shared surface holds every text twice for the web app's own layout; the browser needs neither.
  const { surface: _surface, linksById: _links, ...head } = publication;
  return {
    ...head, appBaseUrl, apiBaseUrl: newsletterApiOrigin(url), languageMode: locals.languageMode,
    article, entries: article ? [] : listEntries(publication), filter: FILTERS.find((kind) => kind === requested) ?? 'all' as const
  };
};
