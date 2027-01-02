/** Titles that the current app's pages gave when they opened a deeper page (the address alone only has a short name). */
import { A } from '../stringsAccount';
import { C } from '../stringsCredits';
import { ALL_MEMORIES, USAGE, plainTitle } from './leafRoutes';

const known: Record<string, string> = { [ALL_MEMORIES]: A.memories.all, [USAGE]: C.usage };

export function rememberTitle(route: string, title: string): void {
	if (title.trim()) known[route] = title.trim();
}

export function titleOf(route: string): string {
	return known[route] ?? plainTitle(route);
}
