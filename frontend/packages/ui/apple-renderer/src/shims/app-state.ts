// Stand-in for SvelteKit's $app/state and $app/stores inside the Apple card renderer.
import { readable } from 'svelte/store';

const url = new URL('https://app.invalid/');
export const page = { url, params: {}, route: { id: null }, state: {}, data: {}, status: 200, error: null, form: null };
export const navigating = { current: null };
export const updated = { current: false, check: async () => false };
export const pageStore = readable(page);
