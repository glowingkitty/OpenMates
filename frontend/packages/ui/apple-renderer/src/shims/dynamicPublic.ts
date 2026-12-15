// Stand-in for SvelteKit's $env/dynamic/public inside the Apple card renderer:
// no runtime public env; config modules fall back to their built-in defaults.
export const env: Record<string, string | undefined> = {};
