/** Titles that the current app's pages gave when they opened a deeper page (the address alone only has a short name). */
import { plainTitle } from './leafRoutes';

const known: Record<string, string> = {};

export function rememberTitle(route: string, title: string): void {
	if (title.trim()) known[route] = title.trim();
}

export function titleOf(route: string): string {
	return known[route] ?? plainTitle(route);
}
