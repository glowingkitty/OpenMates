import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	compilerOptions: {
		runes: true
	},
	kit: {
		serviceWorker: {
			// src/service-worker.ts runs only inside the Apple app's web interface
			// and is registered there by $lib/appShellCache (TASK-6546); browsers
			// keep no web-app service worker (static/sw.js).
			register: false
		},
		adapter: adapter({
			pages: 'build',
			assets: 'build',
			fallback: 'index.html', // SPA fallback for client-side routing
			precompress: process.env.OPENMATES_CI_PRECOMPRESS !== '0',
			strict: true
		}),
		prerender: {
			// Links into the app (/#chat-id=…, /#new-message=…) are read by the app and are no
			// marks on the page, as in svelte.config.js.
			handleMissingId: 'ignore'
		}
	}
};

export default config;
