import { describe, expect, it } from 'vitest';
import {
  diffFileLines, diffPreviewWindow, diffStats, fullFileWithChanges, languageFromPath, type DiffFileLine,
} from './diffFileView';

// Ported 1:1 from packages/openmates-rust/src/work/projects/diff_file_view_tests.rs.
const PATCH = '--- a/index.html\n+++ b/index.html\n@@ -16,5 +16,6 @@\n <ul id="habits"></ul>\n <form>\n-  <button>Add</button>\n+  <button>Add habit</button>\n+  <a href="overview.html">Weekly overview</a>\n </form>\n <script src="src/app.js"></script>\n';
const TWO_HUNKS = '@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -40,2 +40,3 @@\n y\n+z2\n z\n';
const kinds = (lines: DiffFileLine[]) => lines.map((l) => l.kind);
const nums = (l: DiffFileLine) => [l.old_line, l.new_line];

describe('diffFileView (mirrors the Rust core)', () => {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('numbers context and added lines in the new file and removed lines in the old', () => {
    const lines = diffFileLines(PATCH);
    expect(lines).toHaveLength(7);
    expect(nums(lines[0])).toEqual([16, 16]);
    expect(lines[2].kind).toBe('removed');
    expect(nums(lines[2])).toEqual([18, null]);
    expect(lines[3].kind).toBe('added');
    expect(nums(lines[3])).toEqual([null, 18]);
    expect(lines[4].new_line).toBe(19);
    expect(nums(lines[5])).toEqual([19, 20]);
    expect(lines[3].text).toBe('  <button>Add habit</button>');
    expect(lines.every((l) => !l.text.startsWith('@@'))).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('a streaming patch shows the lines received so far', () => {
    const partial = '--- a/index.html\n+++ b/index.html\n@@ -16,5 +16,6 @@\n <ul id="habits"></ul>\n <form>\n-  <butt';
    const lines = diffFileLines(partial);
    expect(kinds(lines)).toEqual(['context', 'context', 'removed']);
    expect(lines[2].text).toBe('  <butt');
    expect(diffFileLines('--- a/x\n+++ b/x\n@@ -1')).toEqual([]);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('separate hunks are joined by a gap', () => {
    const lines = diffFileLines(TWO_HUNKS);
    expect(lines[3].kind).toBe('gap');
    expect(lines[4].new_line).toBe(40);
    expect(lines[5].new_line).toBe(41);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('the preview window is the first change with context inside its hunk', () => {
    const window = diffPreviewWindow(diffFileLines(PATCH));
    expect(window[0].new_line).toBe(16);
    expect(window[window.length - 1].new_line).toBe(21);
    const second = diffPreviewWindow(diffFileLines(TWO_HUNKS));
    expect(second.every((l) => l.kind !== 'gap')).toBe(true);
    expect(second[0].new_line).toBe(1);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('the full file shows every line with the changes in place', () => {
    const file = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).concat([
      '<ul id="habits"></ul>', '<form>', '  <button>Add habit</button>',
      '  <a href="overview.html">Weekly overview</a>', '</form>', '<script src="src/app.js"></script>', '</body>',
    ]);
    const full = fullFileWithChanges(file.join('\n'), PATCH)!;
    expect(full).toHaveLength(file.length + 1);
    expect(full[0].kind).toBe('context');
    expect(nums(full[0])).toEqual([1, 1]);
    expect(full[17].kind).toBe('removed');
    expect(full[18].kind).toBe('added');
    expect(full[19].kind).toBe('added');
    expect(nums(full[20])).toEqual([19, 20]);
    expect(nums(full[22])).toEqual([21, 22]);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('a patch that does not match the file falls back', () => {
    expect(fullFileWithChanges('something else\n', PATCH)).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('a hunk that starts with removed lines keeps them at their own place', () => {
    const file = 'a\nb\nc\nd\ne\nf\n';
    const patch = '@@ -1,2 +1,2 @@\n-A\n+a\n b\n@@ -5,2 +5,1 @@\n-x\n e\n';
    const full = fullFileWithChanges(file, patch)!;
    const removedX = full.findIndex((l) => l.text === 'x');
    expect(full[removedX].kind).toBe('removed');
    expect(full[removedX + 1].text).toBe('e');
    const deletion = fullFileWithChanges(file, '@@ -4,1 +3,0 @@\n-gone\n')!;
    const gone = deletion.findIndex((l) => l.text === 'gone');
    expect(deletion[gone - 1].text).toBe('c');
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('counts changes and derives the language from the path', () => {
    expect(diffStats(PATCH)).toEqual({ added: 2, removed: 1 });
    expect(languageFromPath('src/a.ts')).toBe('typescript');
    expect(languageFromPath('README')).toBe('');
  });
});
