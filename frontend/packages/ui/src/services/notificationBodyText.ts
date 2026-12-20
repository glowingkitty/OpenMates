// frontend/packages/ui/src/services/notificationBodyText.ts
// Flag-off TypeScript twin of the notification body formatter. Faithful port of
// backend/shared/python_utils/notification_body_text.py and, with
// VITE_OPENMATES_RUST_CORE=1, replaced by the Rust core (`sync_notification_body`);
// both are held to packages/openmates-rust/src/notification_body_vectors.json.
//
// Rule (spec `notifications.body.embed-labels`): an embed or other non-text content
// becomes one short `[Type]` label; the text around it stays; raw code, markdown,
// JSON and diff syntax never show. Pure: no I/O, no length limit (callers cut).

const EMBED_TYPE_LABELS: Record<string, string> = {
  code: "Code", code_block: "Code", code_run: "Code",
  diff: "Diff", patch: "Diff",
  sheet: "Sheet", table: "Sheet", spreadsheet: "Sheet",
  document: "Doc", doc: "Doc", pdf: "Doc",
  image: "Image", image_result: "Image",
  video: "Video", audio: "Audio",
  file: "File",
  map: "Map", location: "Map", place: "Map",
  event: "Event", calendar_event: "Event",
  mermaid: "Diagram", diagram: "Diagram", mindmap: "Diagram",
  math_plot: "Chart", chart: "Chart", plot: "Chart",
  website: "Web", web: "Web",
};

const APP_LABELS: Record<string, string> = {
  code: "Code", docs: "Doc", pdf: "Doc", sheets: "Sheet",
  images: "Image", videos: "Video", audio: "Audio", music: "Audio",
  files: "File", maps: "Map", events: "Event", web: "Web",
};

const FENCE_LANGUAGE_LABELS: Record<string, string> = {
  diff: "Diff", patch: "Diff", mermaid: "Diagram", csv: "Sheet", tsv: "Sheet",
};

const FALLBACK_LABEL = "File";
const MARK = "\x00";
// eslint-disable-next-line no-control-regex -- NUL brackets the [Type] label placeholders, matching the Python and Rust formatters
const MARK_RE = /\x00([^\x00\n]+)\x00/gu;
const ID_RE = /^[a-z][a-z0-9_-]*$/u;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const HUNK_RE = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/u;
const DIFF_LINE_RE = /^(?:[-+ ]|@@ |\\ No newline|diff --git |index [0-9a-f])/u;
const TABLE_SEPARATOR_RE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/u;
const WORD = "\\p{L}\\p{N}_";

const mark = (label: string): string => `${MARK}${label}${MARK}`;
const has = (table: Record<string, string>, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);
const titleCase = (text: string): string =>
  text.replace(/[A-Za-z]+/gu, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());

/** Label of a decoded JSON value; "" means the value shows nothing. */
function embedLabel(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "Code";
  const record = value as Record<string, unknown>;
  if (typeof record.type !== "string") return "Code";
  const kind = record.type.toLowerCase();
  if (kind === "app_skill_use") {
    const app = record.app_id;
    if (typeof app === "string" && ID_RE.test(app)) {
      return has(APP_LABELS, app) ? APP_LABELS[app] : titleCase(app.replace(/_/gu, " ").replace(/-/gu, " "));
    }
    return "";
  }
  return has(EMBED_TYPE_LABELS, kind) ? EMBED_TYPE_LABELS[kind] : FALLBACK_LABEL;
}

function partialLabel(fragment: string): string {
  const kind = /"type"\s*:\s*"([^"\\]*)"/u.exec(fragment);
  if (!kind) return "";
  const app = /"app_id"\s*:\s*"([^"\\]*)"/u.exec(fragment);
  return embedLabel({ type: kind[1], app_id: app ? app[1] : null });
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    if (error instanceof SyntaxError) return { ok: false };
    throw error;
  }
}

function jsonObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

function replaceFences(text: string): string {
  const out: string[] = [];
  let cursor = 0;
  const opening = /(```|~~~)([^\n]*)$/gmu;
  for (;;) {
    opening.lastIndex = cursor;
    const match = opening.exec(text);
    if (!match) {
      out.push(text.slice(cursor));
      return out.join("");
    }
    out.push(text.slice(cursor, match.index));
    const fence = match[1];
    const info = match[2].trim();
    const matchEnd = match.index + match[0].length;
    const close = text.indexOf(fence, matchEnd);
    const bodyEnd = close >= 0 ? close : text.length;
    cursor = close >= 0 ? close + fence.length : text.length;
    const body = text.slice(matchEnd, bodyEnd).trim();
    const language = info ? info.split(/\s+/u)[0].toLowerCase() : "";
    let label: string;
    if (has(FENCE_LANGUAGE_LABELS, language)) label = FENCE_LANGUAGE_LABELS[language];
    else if (body.startsWith("{")) {
      const parsed = parseJson(body);
      label = parsed.ok ? embedLabel(parsed.value) : partialLabel(body);
    } else label = "Code";
    out.push(label ? `\n${mark(label)}\n` : "\n");
  }
}

function replaceJsonObjects(text: string): string {
  const out: string[] = [];
  let cursor = 0;
  const pattern = /\{\s*"/gu;
  for (;;) {
    pattern.lastIndex = cursor;
    const match = pattern.exec(text);
    if (!match) {
      out.push(text.slice(cursor));
      return out.join("");
    }
    const start = match.index;
    out.push(text.slice(cursor, start));
    const end = jsonObjectEnd(text, start);
    if (end < 0) {
      const lineEnd = text.indexOf("\n", start);
      const label = partialLabel(lineEnd < 0 ? text.slice(start) : text.slice(start, lineEnd));
      out.push(label ? mark(label) : "");
      cursor = lineEnd < 0 ? text.length : lineEnd;
      continue;
    }
    const parsed = parseJson(text.slice(start, end));
    const label = parsed.ok ? embedLabel(parsed.value) : "Code";
    out.push(label ? mark(label) : "");
    cursor = end;
  }
}

function replaceDiffs(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const next = index + 1 < lines.length ? lines[index + 1] : "";
    const header = line.indexOf("--- ");
    const startsHeader = (header === 0 || (header > 0 && " \t".includes(line[header - 1]))) && next.startsWith("+++ ");
    const startsHunk = HUNK_RE.test(line) || line.startsWith("diff --git ");
    if (!(startsHeader || startsHunk)) {
      out.push(line);
      index += 1;
      continue;
    }
    const prefix = startsHeader ? line.slice(0, header) : "";
    index += startsHeader ? 2 : 1;
    while (index < lines.length && lines[index] && DIFF_LINE_RE.test(lines[index])) index += 1;
    out.push(`${prefix}\n${mark("Diff")}`);
  }
  return out.join("\n");
}

function replaceTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    if (!lines[index].trim().startsWith("|")) {
      out.push(lines[index]);
      index += 1;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end].trim().startsWith("|")) end += 1;
    const block = lines.slice(index, end);
    if (block.some((row) => TABLE_SEPARATOR_RE.test(row.trim()))) out.push(mark("Sheet"));
    else out.push(...block);
    index = end;
  }
  return out.join("\n");
}

function inlineEmbed(_match: string, inner: string): string {
  let words = inner.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length > 0 && /^\d+$/u.test(words[0])) words = words.slice(1);
  const word = words.length === 1 ? words[0] : "";
  const singular = word.endsWith("s") && has(EMBED_TYPE_LABELS, word.slice(0, -1)) ? word.slice(0, -1) : word;
  return mark(has(EMBED_TYPE_LABELS, singular) ? EMBED_TYPE_LABELS[singular] : FALLBACK_LABEL);
}

/** Notification body of `content`; "" when nothing readable is left. */
export function notificationBodyText(content: string | undefined | null): string {
  let text = (content || "").replace(/\r\n/gu, "\n").replace(/\r/gu, "\n").split(MARK).join("");
  text = replaceFences(text);
  text = replaceJsonObjects(text);
  text = replaceDiffs(text);
  text = replaceTables(text);
  text = text.replace(/!?\[([^\]\n]*)\]\(embed:[^)\s]*\)/gu, inlineEmbed);
  text = text.replace(/!\[[^\]\n]*\]\([^)\s]*\)/gu, () => mark("Image"));
  text = text.replace(/\[([^\]\n]+)\]\([^)\s]*\)/gu, "$1");
  text = text.replace(/\[embed:[^\]\s]*\]|embed:[^\s)\]]+/gu, () => mark(FALLBACK_LABEL));
  text = text.replace(/^[ \t]{0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gmu, "");
  text = text.replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gmu, "");
  text = text.replace(/(\*\*|__)([^\n]+?)\1/gu, "$2");
  text = text.replace(new RegExp(`(?<![${WORD}*])\\*(?!\\s)([^*\\n]+?)(?<!\\s)\\*(?![${WORD}*])`, "gu"), "$1");
  text = text.replace(new RegExp(`(?<![${WORD}])_(?!\\s)([^_\\n]+?)(?<!\\s)_(?![${WORD}])`, "gu"), "$1");
  text = text.replace(/`([^`\n]+)`/gu, "$1");
  text = text.replace(UUID_RE, "");
  const lines = text
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/gu, " ").trim())
    .filter((line) => line !== "");
  const merged: string[] = [];
  let glue = false;
  for (const line of lines) {
    const labelOnly = line.replace(MARK_RE, "").trim() === "";
    if (merged.length > 0 && (glue || labelOnly)) merged[merged.length - 1] = `${merged[merged.length - 1]} ${line}`;
    else merged.push(line);
    glue = labelOnly;
  }
  let body = merged.join("\n");
  // eslint-disable-next-line no-control-regex -- NUL brackets the [Type] label placeholders, matching the Python and Rust formatters
  body = body.replace(/(\x00[^\x00\n]+\x00)(?:[ ]*\1)+/gu, "$1");
  body = body.replace(MARK_RE, "[$1]");
  return body.replace(/[ ]{2,}/gu, " ").trim();
}

/** Cut a notice body the way the notice shows it: `max` UTF-16 units, then `...`. */
export function cutNotificationBody(body: string, max: number): string {
  return body.length > max ? `${body.substring(0, max)}...` : body;
}
