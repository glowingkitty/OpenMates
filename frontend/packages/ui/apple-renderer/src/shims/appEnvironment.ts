// Stand-in for SvelteKit's $app/environment inside the Apple card renderer bundle.
// The renderer always runs in a WKWebView, never during SSR.
export const browser = true;
export const dev = false;
export const building = false;
export const version = 'apple-card-renderer';
