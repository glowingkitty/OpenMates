// Vite plugin for the Apple card renderer: resolve `@repo/ui` barrel imports
// to the module that defines each name.
//
// The UI barrel (packages/ui/index.ts) re-exports the whole web app, including
// ActiveChat, the composer, TipTap and every locale bundle. Dynamic imports in
// those modules are never tree-shaken, so importing one name from the barrel
// would ship tens of megabytes of unrelated code. This plugin reads index.ts,
// maps every exported name to its source module, and rewrites
// `import { a, b as c } from '@repo/ui'` into direct imports. A name it cannot
// map fails the build, so the bundle never silently falls back to the barrel.

import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

interface NameSource {
  file: string;
  imported: string;
}

const SOURCE_EXTENSIONS = ['', '.ts', '.js', '/index.ts', '/index.js'];

function resolveFile(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = base + extension;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function parseNameList(list: string): Array<{ imported: string; exported: string }> {
  return list
    .split(',')
    .map((part) => part.replace(/\/\/.*$/gm, '').replace(/\btype\s+/, '').trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
      if (!match) throw new Error(`apple-renderer barrel: cannot parse export "${part}"`);
      return { imported: match[1], exported: match[2] ?? match[1] };
    });
}

/** Names a module exports, mapped to the file that defines them. */
function moduleExports(file: string, seen = new Set<string>()): Map<string, NameSource> {
  const names = new Map<string, NameSource>();
  if (seen.has(file)) return names;
  seen.add(file);
  const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  for (const match of source.matchAll(/export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|type|interface|enum|abstract\s+class)\s+([\w$]+)/g)) {
    names.set(match[1], { file, imported: match[1] });
  }
  for (const match of source.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const target = resolveFile(file, match[2]) ?? match[2];
    for (const { imported, exported } of parseNameList(match[1])) {
      names.set(exported, { file: target, imported });
    }
  }
  for (const match of source.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*;?(?!\s*from)/g)) {
    for (const { imported, exported } of parseNameList(match[1])) {
      if (!names.has(exported)) names.set(exported, { file, imported });
    }
  }
  for (const match of source.matchAll(/export\s+\*\s+from\s*['"]([^'"]+)['"]/g)) {
    const target = resolveFile(file, match[1]);
    if (!target) continue;
    for (const [name, origin] of moduleExports(target, seen)) {
      if (!names.has(name)) names.set(name, origin);
    }
  }
  return names;
}

const BARREL_IMPORT = /^[ \t]*import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]@repo\/ui['"]\s*;?/gm;

export function directBarrelImports(barrelFile: string): Plugin {
  let exportsMap: Map<string, NameSource> | null = null;
  return {
    name: 'apple-renderer-direct-barrel-imports',
    enforce: 'pre',
    transform(code, id) {
      if (!code.includes('@repo/ui') || id.includes('/node_modules/')) return null;
      if (!/\.(svelte|ts|js)(\?|$)/.test(id)) return null;
      exportsMap ??= moduleExports(barrelFile);
      let changed = false;
      const rewritten = code.replace(BARREL_IMPORT, (_statement, typeOnly: string | undefined, list: string) => {
        if (typeOnly) {
          changed = true;
          return '';
        }
        const byFile = new Map<string, string[]>();
        for (const part of list.split(',').map((p) => p.trim()).filter(Boolean)) {
          if (part.startsWith('type ')) continue;
          const match = part.match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
          if (!match) throw new Error(`apple-renderer barrel: cannot parse import "${part}" in ${id}`);
          const origin = exportsMap!.get(match[1]);
          if (!origin) throw new Error(`apple-renderer barrel: "${match[1]}" is not exported by @repo/ui (${id})`);
          const local = match[2] ?? match[1];
          const binding = origin.imported === 'default' ? `default as ${local}` : origin.imported === local ? local : `${origin.imported} as ${local}`;
          byFile.set(origin.file, [...(byFile.get(origin.file) ?? []), binding]);
        }
        changed = true;
        return [...byFile].map(([file, bindings]) => `import { ${bindings.join(', ')} } from ${JSON.stringify(file)};`).join('\n');
      });
      return changed ? { code: rewritten, map: null } : null;
    },
  };
}
