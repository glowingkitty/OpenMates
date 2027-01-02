import type { PageServerLoad } from './$types';
import { getUpcomingOpenMatesEventCards } from '@repo/public-site/data/events';
import { siteOrigin, appOrigin, isDevelopmentHost } from '$lib/server/origins';

export const load: PageServerLoad = ({ url, locals, setHeaders }) => {
  setHeaders({ 'Cache-Control': 'private, no-store', Vary: 'Accept-Language, Cookie' });
  const language = locals.language;
  const websiteBaseUrl = siteOrigin(url);
  const appBaseUrl = appOrigin(url);
  return {
    appBaseUrl, websiteBaseUrl, language, languageMode: locals.languageMode,
    events: getUpcomingOpenMatesEventCards(new Date(), appBaseUrl, language).map(event => {
      const href = new URL(event.href);
      if (locals.languageMode === 'manual') href.searchParams.set('lang', language);
      return { ...event, href: href.href };
    }),
    canonicalUrl: `${websiteBaseUrl}/`, isDevHost: isDevelopmentHost(url)
  };
};
