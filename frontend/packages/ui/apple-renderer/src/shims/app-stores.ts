// Stand-in for SvelteKit's $app/stores inside the Apple card renderer.
import { readable } from 'svelte/store';
import { page as pageValue } from './app-state';

export const page = readable(pageValue);
export const navigating = readable(null);
export const updated = { subscribe: readable(false).subscribe, check: async () => false };
