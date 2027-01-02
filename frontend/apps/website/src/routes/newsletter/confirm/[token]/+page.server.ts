import type { PageServerLoad } from './$types';
import { appOrigin, newsletterApiOrigin, siteOrigin } from '$lib/server/origins';
import { signalGroupUrl } from '@repo/public-site/data/siteMetadata';
export const load: PageServerLoad = ({ params, url, locals, setHeaders }) => {
  setHeaders({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, no-store' });
  const language = locals.language;
  return { apiBaseUrl: newsletterApiOrigin(url), signalUrl: signalGroupUrl, token: params.token, language, languageMode: locals.languageMode, appBaseUrl: appOrigin(url), websiteBaseUrl: siteOrigin(url) };
};
