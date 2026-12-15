// Builds the Apple card renderer: the web app's embed cards as a small local
// bundle the native app ships and serves from its own URL scheme.
// Output: apple/OpenMates/Resources/WebCardRenderer (committed, like MermaidRuntime).
// Build: python3 scripts/build_apple_card_renderer.py
// Design: docs/architecture/apple/web-card-renderer.md

import { defineConfig, type Plugin } from 'vite';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { directBarrelImports } from './barrelImports';

const here = path.dirname(fileURLToPath(import.meta.url));
const uiRoot = path.resolve(here, '..');
const repoRoot = path.resolve(uiRoot, '../../..');
/** Web modules the renderer swaps for native-fed versions. Each replacement
 *  may import the original itself (it re-exports the real helpers). */
const replacements = new Map<string, string>([
  [path.resolve(uiRoot, 'src/services/embedResolver.ts'), path.resolve(here, 'src/embedSource.ts')],
  [path.resolve(uiRoot, 'src/i18n/setup.ts'), path.resolve(here, 'src/i18nSetup.ts')],
  [path.resolve(uiRoot, 'src/services/voiceCallDetector.ts'), path.resolve(here, 'src/voiceDetectorUnavailable.ts')],
]);
const replacedNames = new RegExp(
  `(${[...replacements.keys()].map((file) => path.basename(file, '.ts')).join('|')})(\\.ts)?$`,
);
const replacementFiles = new Set(replacements.values());

function nativeReplacements(): Plugin {
  return {
    name: 'apple-renderer-native-replacements',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || replacementFiles.has(importer)) return null;
      if (!replacedNames.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved ? replacements.get(resolved.id) ?? null : null;
    },
  };
}

export default defineConfig({
  root: here,
  base: './',
  plugins: [directBarrelImports(path.resolve(uiRoot, 'index.ts')), nativeReplacements(), svelte({ preprocess: vitePreprocess(), compilerOptions: { runes: true } })],
  resolve: {
    alias: [
      { find: '$app/environment', replacement: path.resolve(here, 'src/shims/appEnvironment.ts') },
      { find: '$app/navigation', replacement: path.resolve(here, 'src/shims/app-navigation.ts') },
      { find: '$app/state', replacement: path.resolve(here, 'src/shims/app-state.ts') },
      { find: '$app/stores', replacement: path.resolve(here, 'src/shims/app-stores.ts') },
      { find: '$env/dynamic/public', replacement: path.resolve(here, 'src/shims/dynamicPublic.ts') },
      { find: '@openmates/ui', replacement: uiRoot },
    ],
    conditions: ['svelte', 'browser', 'import'],
  },
  define: {
    'import.meta.env.VITE_ENV': JSON.stringify('production'),
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: path.resolve(repoRoot, 'apple/OpenMates/Resources/WebCardRenderer'),
    emptyOutDir: true,
    target: 'safari16',
    sourcemap: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 4000,
    modulePreload: false,
    rolldownOptions: {
      // Hash-only file names: module names like `app-environment` would match
      // repository ignore rules (`*-env*`) and silently drop a chunk from git.
      output: {
        entryFileNames: 'assets/[hash].js',
        chunkFileNames: 'assets/[hash].js',
        assetFileNames: 'assets/[hash][extname]',
      },
      treeshake: {
        // The UI barrel (`@repo/ui`) re-exports the whole web app. Its own
        // TS/Svelte modules have no import-time side effects that cards need,
        // so unused re-exports drop out. Styles and dependencies keep theirs.
        moduleSideEffects: (id: string) =>
          !id.startsWith(uiRoot + '/') ||
          id.startsWith(here + '/') ||
          /\.css($|\?)|[?&]type=style|[?&]svelte&type=style/.test(id),
      },
    },
  },
});
