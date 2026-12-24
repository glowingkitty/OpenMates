/**
 * Own guard of /dev/timeline, next to the /dev layout's host check: that check also lets
 * preview addresses through, where a production build would talk to the production API with a
 * real login. This one asks which API the app really uses (the app's own `getApiUrl`).
 */
import { apiUrls, getApiUrl } from '@openmates/ui/src/config/api';

const originOf = (url: string): string => new URL(url, window.location.href).origin;

export function usesProductionApi(): boolean {
	return originOf(getApiUrl()) === originOf(apiUrls.production);
}
