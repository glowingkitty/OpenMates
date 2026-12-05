/**
 * frontend/packages/ui/src/components/embeds/code/diffFileView.ts
 *
 * mirrors packages/openmates-rust/src/work/projects/diff_file_view.rs (web render
 * path is synchronous; Apple uses the core).
 *
 * Pure transform from the unified-diff text of a ```diff:<path>``` fence into
 * file-view lines (real line numbers, added/removed marks, no +/-/@@ text).
 * Tolerates a still-streaming fence whose last hunk is partial.
 */

export type DiffLineKind = 'context' | 'added' | 'removed' | 'gap';

export interface DiffFileLine {
  kind: DiffLineKind;
  /** Number in the file before the edit (1-based); null for added lines and gaps. */
  old_line: number | null;
  /** Number in the file after the edit (1-based); null for removed lines and gaps. */
  new_line: number | null;
  text: string;
}

/** Lines a preview shows before and after the first changed block at least. */
export const PREVIEW_MIN_CONTEXT = 1;
/** Lines a preview window aims for, so a one-line change still shows its surroundings. */
export const PREVIEW_TARGET_LINES = 7;
const PREVIEW_MAX_CONTEXT = 3;

const HUNK_START = /^@@\s*-(\d+)\S*\s+\+(\d+)(,0)?\b/;

/** Like Rust str::lines(): split on \n, drop a final empty piece, strip a trailing \r. */
function rustLines(text: string): string[] {
  const rows = text.split('\n');
  if (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
  return rows.map((row) => (row.endsWith('\r') ? row.slice(0, -1) : row));
}

function line(kind: DiffLineKind, old_line: number | null, new_line: number | null, text: string): DiffFileLine {
  return { kind, old_line, new_line, text };
}

/** Every hunk as file lines with a gap between hunks; headers and "\\" notes are dropped. */
export function diffFileLines(patch: string): DiffFileLine[] {
  return positionedLines(patch).map(([entry]) => entry);
}

/**
 * diffFileLines plus, per line, the new-file line it sits before or on: a removed
 * line precedes the new-file line its own hunk had reached ("+c,0" sits after c).
 */
function positionedLines(patch: string): Array<[DiffFileLine, number]> {
  const lines: Array<[DiffFileLine, number]> = [];
  let numbers: { old: number; new: number } | null = null;
  for (const raw of rustLines(patch || '')) {
    if (raw.startsWith('@@')) {
      const match = HUNK_START.exec(raw);
      if (match) {
        if (numbers) lines.push([line('gap', null, null, ''), 0]);
        numbers = { old: Number(match[1]), new: Number(match[2]) + (match[3] ? 1 : 0) };
      }
      continue;
    }
    if (!numbers) continue;
    if (raw.startsWith('+++') || raw.startsWith('---') || raw.startsWith('\\')) continue;
    const marker = raw[0];
    const position = numbers.new;
    if (marker === '+') lines.push([line('added', null, numbers.new++, raw.slice(1)), position]);
    else if (marker === '-') lines.push([line('removed', numbers.old++, null, raw.slice(1)), position]);
    else {
      lines.push([line('context', numbers.old++, numbers.new++, raw.startsWith(' ') ? raw.slice(1) : raw), position]);
    }
  }
  return lines;
}

function isChange(entry: DiffFileLine): boolean {
  return entry.kind === 'added' || entry.kind === 'removed';
}

export function firstChangeIndex(lines: DiffFileLine[]): number {
  return lines.findIndex(isChange);
}

/** First changed block with context before and after it, never crossing a gap. */
export function diffPreviewWindow(lines: DiffFileLine[]): DiffFileLine[] {
  const first = firstChangeIndex(lines);
  if (first < 0) {
    const gap = lines.findIndex((l) => l.kind === 'gap');
    return gap < 0 ? lines.slice() : lines.slice(0, gap);
  }
  let last = first;
  while (last + 1 < lines.length && isChange(lines[last + 1])) last++;
  const block = last - first + 1;
  const context = Math.min(PREVIEW_MAX_CONTEXT, Math.max(PREVIEW_MIN_CONTEXT, Math.floor(Math.max(0, PREVIEW_TARGET_LINES - block) / 2)));
  let hunkStart = 0;
  for (let i = first - 1; i >= 0; i--) {
    if (lines[i].kind === 'gap') { hunkStart = i + 1; break; }
  }
  let hunkEnd = lines.length;
  for (let i = last; i < lines.length; i++) {
    if (lines[i].kind === 'gap') { hunkEnd = i; break; }
  }
  return lines.slice(Math.max(first - context, hunkStart), Math.min(last + 1 + context, hunkEnd));
}

export function diffStats(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const entry of diffFileLines(patch)) {
    if (entry.kind === 'added') added++;
    else if (entry.kind === 'removed') removed++;
  }
  return { added, removed };
}

/**
 * The whole saved file with the changes in place (removed lines inline before the
 * line that followed them). Null when an added or context line differs from the
 * file at its number, so the caller falls back to diffFileLines.
 */
export function fullFileWithChanges(newText: string, patch: string): DiffFileLine[] | null {
  const hunks = positionedLines(patch);
  const file = rustLines(newText);
  const removedBefore = new Map<number, DiffFileLine[]>();
  const added = new Set<number>();
  for (const [entry, position] of hunks) {
    if (entry.kind === 'gap') continue;
    if (entry.kind === 'removed') {
      const bucket = removedBefore.get(position) ?? [];
      bucket.push(entry);
      removedBefore.set(position, bucket);
      continue;
    }
    const number = entry.new_line as number;
    const fileLine = file[number - 1];
    if (fileLine === undefined || fileLine.trimEnd() !== entry.text.trimEnd()) return null;
    if (entry.kind === 'added') added.add(number);
  }
  const result: DiffFileLine[] = [];
  let offset = 0;
  file.forEach((text, index) => {
    const number = index + 1;
    for (const gone of removedBefore.get(number) ?? []) {
      result.push({ ...gone });
      offset++;
    }
    removedBefore.delete(number);
    if (added.has(number)) {
      result.push(line('added', null, number, text));
      offset--;
    } else {
      result.push(line('context', number + offset, number, text));
    }
  });
  for (const rest of removedBefore.values()) for (const gone of rest) result.push({ ...gone });
  return result;
}

const EXTENSION_LANGUAGE: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript',
  py: 'python', rs: 'rust', rb: 'ruby', kt: 'kotlin', cs: 'csharp', sh: 'bash', yml: 'yaml',
  md: 'markdown', svelte: 'xml', html: 'xml', vue: 'xml', htm: 'xml',
};

/** Syntax-highlight language for a Project path, from its extension. */
export function languageFromPath(path: string | undefined): string {
  const name = (path || '').split(/[/\\]/).pop() || '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return name.toLowerCase() === 'dockerfile' ? 'dockerfile' : '';
  const extension = name.slice(dot + 1).toLowerCase();
  return EXTENSION_LANGUAGE[extension] ?? extension;
}
