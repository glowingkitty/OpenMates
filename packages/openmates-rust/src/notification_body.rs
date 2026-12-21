//! Readable notification body text of a message, with embeds as `[Type]` labels.
//!
//! Shared client core twin of `backend/shared/python_utils/notification_body_text.py`
//! (the server formatter behind APNs and Web Push bodies). Web (Worker, wasm) and
//! Apple (UniFFI) local notifications call `notification_body_text`; all three are
//! held to `notification_body_vectors.json`. Spec `notifications.body.embed-labels`.
//!
//! Deterministic, free of I/O and length limits. The Python lookbehind/lookahead and
//! backreference regexes are scanned by hand because the `regex` crate has neither.

use regex::{Captures, NoExpand, Regex};
use serde_json::Value;
use std::sync::LazyLock;

const MARK: char = '\u{0}';

/// Embed `type` values to labels; unknown types are `FALLBACK_LABEL`.
fn embed_type_label(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "code" | "code_block" | "code_run" => "Code",
        "diff" | "patch" => "Diff",
        "sheet" | "table" | "spreadsheet" => "Sheet",
        "document" | "doc" | "pdf" => "Doc",
        "image" | "image_result" => "Image",
        "video" => "Video",
        "audio" => "Audio",
        "file" => "File",
        "map" | "location" | "place" => "Map",
        "event" | "calendar_event" => "Event",
        "mermaid" | "diagram" | "mindmap" => "Diagram",
        "math_plot" | "chart" | "plot" => "Chart",
        "website" | "web" => "Web",
        _ => return None,
    })
}

fn app_label(app: &str) -> Option<&'static str> {
    Some(match app {
        "code" => "Code",
        "docs" | "pdf" => "Doc",
        "sheets" => "Sheet",
        "images" => "Image",
        "videos" => "Video",
        "audio" | "music" => "Audio",
        "files" => "File",
        "maps" => "Map",
        "events" => "Event",
        "web" => "Web",
        _ => return None,
    })
}

fn fence_language_label(language: &str) -> Option<&'static str> {
    Some(match language {
        "diff" | "patch" => "Diff",
        "mermaid" => "Diagram",
        "csv" | "tsv" => "Sheet",
        _ => return None,
    })
}

const FALLBACK_LABEL: &str = "File";

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("static notification body pattern")
}

static MARK_RE: LazyLock<Regex> = LazyLock::new(|| re(r"\x00([^\x00\n]+)\x00"));
static UUID_RE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
});
static HUNK_RE: LazyLock<Regex> = LazyLock::new(|| re(r"^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@"));
static DIFF_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(?:[-+ ]|@@ |\\ No newline|diff --git |index [0-9a-f])"));
static FENCE_OPEN_RE: LazyLock<Regex> = LazyLock::new(|| re(r"(?m)(```|~~~)([^\n]*)$"));
static JSON_START_RE: LazyLock<Regex> = LazyLock::new(|| re(r#"\{\s*""#));
static TYPE_RE: LazyLock<Regex> = LazyLock::new(|| re(r#""type"\s*:\s*"([^"\\]*)""#));
static APP_ID_RE: LazyLock<Regex> = LazyLock::new(|| re(r#""app_id"\s*:\s*"([^"\\]*)""#));
static TABLE_SEPARATOR_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$"));
static INLINE_EMBED_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"!?\[([^\]\n]*)\]\(embed:[^)\s]*\)"));
static IMAGE_RE: LazyLock<Regex> = LazyLock::new(|| re(r"!\[[^\]\n]*\]\([^)\s]*\)"));
static LINK_RE: LazyLock<Regex> = LazyLock::new(|| re(r"\[([^\]\n]+)\]\([^)\s]*\)"));
static BARE_EMBED_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"\[embed:[^\]\s]*\]|embed:[^\s)\]]+"));
static HR_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?m)^[ \t]{0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$"));
static LINE_MARKER_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?m)^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)"));
static INLINE_CODE_RE: LazyLock<Regex> = LazyLock::new(|| re(r"`([^`\n]+)`"));
static SPACE_RUN_RE: LazyLock<Regex> = LazyLock::new(|| re("[ \t\u{c}\u{b}\u{a0}]+"));
static DOUBLE_SPACE_RE: LazyLock<Regex> = LazyLock::new(|| re(" {2,}"));

fn mark(label: &str) -> String {
    format!("{MARK}{label}{MARK}")
}

/// Python `str.title()` on an app id (letters after a non-letter start a word).
fn title_case(text: &str) -> String {
    let mut out = String::new();
    let mut in_word = false;
    for c in text.chars() {
        if c.is_alphabetic() {
            if in_word {
                out.extend(c.to_lowercase());
            } else {
                out.extend(c.to_uppercase());
            }
            in_word = true;
        } else {
            out.push(c);
            in_word = false;
        }
    }
    out
}

fn is_app_id(app: &str) -> bool {
    let mut chars = app.chars();
    matches!(chars.next(), Some('a'..='z'))
        && chars.all(|c| matches!(c, 'a'..='z' | '0'..='9' | '_' | '-'))
}

/// Label of an embed type plus optional app id; "" shows nothing.
fn typed_label(kind: &str, app: Option<&str>) -> String {
    let kind = kind.to_lowercase();
    if kind == "app_skill_use" {
        return match app {
            Some(app) if is_app_id(app) => app_label(app)
                .map(str::to_string)
                .unwrap_or_else(|| title_case(&app.replace(['_', '-'], " "))),
            _ => String::new(),
        };
    }
    embed_type_label(&kind).unwrap_or(FALLBACK_LABEL).to_string()
}

/// Label of a decoded JSON value: an embed reference or other structured data.
fn embed_label(value: &Value) -> String {
    match value.get("type").and_then(Value::as_str) {
        Some(kind) => typed_label(kind, value.get("app_id").and_then(Value::as_str)),
        None => "Code".to_string(),
    }
}

/// Label of a JSON reference cut off mid-stream; only `type`/`app_id` are read.
fn partial_label(fragment: &str) -> String {
    let Some(kind) = TYPE_RE.captures(fragment) else { return String::new() };
    let app = APP_ID_RE.captures(fragment);
    typed_label(&kind[1], app.as_ref().map(|c| c.get(1).map_or("", |m| m.as_str())))
}

/// Index after the `}` closing the object at `start`, if it closes.
fn json_object_end(text: &str, start: usize) -> Option<usize> {
    let (mut depth, mut in_string, mut escaped) = (0i64, false, false);
    for (offset, byte) in text.as_bytes()[start..].iter().enumerate() {
        let index = start + offset;
        if in_string {
            if escaped {
                escaped = false;
            } else if *byte == b'\\' {
                escaped = true;
            } else if *byte == b'"' {
                in_string = false;
            }
        } else if *byte == b'"' {
            in_string = true;
        } else if *byte == b'{' {
            depth += 1;
        } else if *byte == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(index + 1);
            }
        }
    }
    None
}

fn push_label(out: &mut String, label: &str) {
    if !label.is_empty() {
        out.push_str(&mark(label));
    }
}

fn replace_fences(text: &str) -> String {
    let mut out = String::new();
    let mut cursor = 0;
    while let Some(caps) = FENCE_OPEN_RE.captures_at(text, cursor) {
        let whole = caps.get(0).expect("whole match");
        out.push_str(&text[cursor..whole.start()]);
        let fence = &caps[1];
        let info = caps[2].trim();
        let close = text[whole.end()..].find(fence).map(|i| i + whole.end());
        let body_end = close.unwrap_or(text.len());
        cursor = close.map_or(text.len(), |c| c + fence.len());
        let body = text[whole.end()..body_end].trim();
        let language = info.split_whitespace().next().unwrap_or("").to_lowercase();
        let label = if let Some(label) = fence_language_label(&language) {
            label.to_string()
        } else if body.starts_with('{') {
            match serde_json::from_str::<Value>(body) {
                Ok(value) => embed_label(&value),
                Err(_) => partial_label(body),
            }
        } else {
            "Code".to_string()
        };
        if label.is_empty() {
            out.push('\n');
        } else {
            out.push_str(&format!("\n{}\n", mark(&label)));
        }
    }
    out.push_str(&text[cursor..]);
    out
}

fn replace_json_objects(text: &str) -> String {
    let mut out = String::new();
    let mut cursor = 0;
    while let Some(found) = JSON_START_RE.find_at(text, cursor) {
        let start = found.start();
        out.push_str(&text[cursor..start]);
        match json_object_end(text, start) {
            None => {
                let line_end = text[start..].find('\n').map(|i| i + start);
                let fragment = &text[start..line_end.unwrap_or(text.len())];
                push_label(&mut out, &partial_label(fragment));
                cursor = line_end.unwrap_or(text.len());
            }
            Some(end) => {
                let label = match serde_json::from_str::<Value>(&text[start..end]) {
                    Ok(value) => embed_label(&value),
                    Err(_) => "Code".to_string(),
                };
                push_label(&mut out, &label);
                cursor = end;
            }
        }
    }
    out.push_str(&text[cursor..]);
    out
}

fn replace_diffs(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out: Vec<String> = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        let next = lines.get(index + 1).copied().unwrap_or("");
        let header = line.find("--- ");
        let starts_header = header.is_some_and(|h| {
            h == 0 || matches!(line.as_bytes()[h - 1], b' ' | b'\t')
        }) && next.starts_with("+++ ");
        let starts_hunk = HUNK_RE.is_match(line) || line.starts_with("diff --git ");
        if !(starts_header || starts_hunk) {
            out.push(line.to_string());
            index += 1;
            continue;
        }
        let prefix = if starts_header { &line[..header.unwrap_or(0)] } else { "" };
        index += if starts_header { 2 } else { 1 };
        while index < lines.len() && !lines[index].is_empty() && DIFF_LINE_RE.is_match(lines[index]) {
            index += 1;
        }
        out.push(format!("{prefix}\n{}", mark("Diff")));
    }
    out.join("\n")
}

fn replace_tables(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out: Vec<String> = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        if !lines[index].trim().starts_with('|') {
            out.push(lines[index].to_string());
            index += 1;
            continue;
        }
        let mut end = index;
        while end < lines.len() && lines[end].trim().starts_with('|') {
            end += 1;
        }
        let block = &lines[index..end];
        if block.iter().any(|row| TABLE_SEPARATOR_RE.is_match(row.trim())) {
            out.push(mark("Sheet"));
        } else {
            out.extend(block.iter().map(|row| row.to_string()));
        }
        index = end;
    }
    out.join("\n")
}

fn inline_embed(caps: &Captures) -> String {
    let lowered = caps[1].trim().to_lowercase();
    let mut words: Vec<&str> = lowered.split_whitespace().collect();
    if words.first().is_some_and(|w| w.chars().all(|c| c.is_ascii_digit())) {
        words.remove(0);
    }
    let word = if words.len() == 1 { words[0] } else { "" };
    let singular = match word.strip_suffix('s') {
        Some(stem) if embed_type_label(stem).is_some() => stem,
        _ => word,
    };
    mark(embed_type_label(singular).unwrap_or(FALLBACK_LABEL))
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// `(\*\*|__)(.+?)\1` -> `\2`.
fn strip_strong(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if (c == '*' || c == '_') && chars.get(i + 1) == Some(&c) {
            // Lazy `.+?`: first k >= 1 non-newline chars followed by the delimiter.
            let mut k = 1;
            let mut found = None;
            while i + 2 + k <= chars.len() && chars[i + 2 + k - 1] != '\n' {
                if chars.get(i + 2 + k) == Some(&c) && chars.get(i + 3 + k) == Some(&c) {
                    found = Some(k);
                    break;
                }
                k += 1;
            }
            if let Some(k) = found {
                out.extend(&chars[i + 2..i + 2 + k]);
                i += 4 + k;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

/// Single-delimiter emphasis: `*x*` (`star`) or `_x_`, with the Python lookarounds.
fn strip_emphasis(text: &str, delim: char) -> String {
    let star = delim == '*';
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == delim && emphasis_end(&chars, i, delim, star).is_some() {
            let end = emphasis_end(&chars, i, delim, star).unwrap_or(i);
            out.extend(&chars[i + 1..end]);
            i = end + 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Index of the closing delimiter of an emphasis run opening at `i`, if it matches.
fn emphasis_end(chars: &[char], i: usize, delim: char, star: bool) -> Option<usize> {
    if i > 0 && (is_word(chars[i - 1]) || (star && chars[i - 1] == '*')) {
        return None;
    }
    if chars.get(i + 1).is_none_or(|c| c.is_whitespace()) {
        return None;
    }
    let mut end = i + 1;
    while end < chars.len() && chars[end] != delim && chars[end] != '\n' {
        end += 1;
    }
    // The group excludes the delimiter, so only the first delimiter can close it.
    if end >= chars.len() || chars[end] != delim || end == i + 1 || chars[end - 1].is_whitespace() {
        return None;
    }
    match chars.get(end + 1) {
        Some(&after) if is_word(after) || (star && after == '*') => None,
        _ => Some(end),
    }
}

/// `(\x00[^\x00\n]+\x00)(?:[ ]*\1)+` -> `\1`.
fn collapse_repeated_labels(body: &str) -> String {
    let mut out = String::new();
    let mut pos = 0;
    while let Some(found) = MARK_RE.find_at(body, pos) {
        out.push_str(&body[pos..found.start()]);
        let label = found.as_str();
        let mut end = found.end();
        loop {
            let rest = &body[end..];
            let skipped = rest.len() - rest.trim_start_matches(' ').len();
            if rest[skipped..].starts_with(label) {
                end += skipped + label.len();
            } else {
                break;
            }
        }
        out.push_str(label);
        pos = end;
    }
    out.push_str(&body[pos..]);
    out
}

/// Notification body of `content`: embeds and other non-text content become one
/// short `[Type]` label, the surrounding text stays, and label-only lines join
/// their neighbours with a space. Returns "" when nothing readable is left.
pub fn notification_body_text(content: &str) -> String {
    let text = content.replace("\r\n", "\n").replace('\r', "\n").replace(MARK, "");
    let text = replace_fences(&text);
    let text = replace_json_objects(&text);
    let text = replace_diffs(&text);
    let text = replace_tables(&text);
    let text = INLINE_EMBED_RE.replace_all(&text, |c: &Captures| inline_embed(c)).into_owned();
    let text = IMAGE_RE.replace_all(&text, NoExpand(&mark("Image"))).into_owned();
    let text = LINK_RE.replace_all(&text, "${1}").into_owned();
    let text = BARE_EMBED_RE.replace_all(&text, NoExpand(&mark(FALLBACK_LABEL))).into_owned();
    let text = HR_RE.replace_all(&text, "").into_owned();
    let text = LINE_MARKER_RE.replace_all(&text, "").into_owned();
    let text = strip_strong(&text);
    let text = strip_emphasis(&text, '*');
    let text = strip_emphasis(&text, '_');
    let text = INLINE_CODE_RE.replace_all(&text, "${1}").into_owned();
    let text = UUID_RE.replace_all(&text, "").into_owned();
    let lines: Vec<String> = text
        .split('\n')
        .map(|line| SPACE_RUN_RE.replace_all(line, " ").trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    let mut merged: Vec<String> = Vec::new();
    let mut glue = false;
    for line in lines {
        let label_only = MARK_RE.replace_all(&line, "").trim().is_empty();
        match merged.last_mut() {
            Some(last) if glue || label_only => {
                last.push(' ');
                last.push_str(&line);
            }
            _ => merged.push(line),
        }
        glue = label_only;
    }
    let body = collapse_repeated_labels(&merged.join("\n"));
    let body = MARK_RE.replace_all(&body, "[${1}]").into_owned();
    DOUBLE_SPACE_RE.replace_all(&body, " ").trim().to_string()
}

/// JSON entry of the web Worker op `notificationBody`: `{content?: string|null}`
/// in, `{"body": string}` out.
///
/// # Errors
/// `protocol` when the input is not a JSON object or `content` is neither a
/// string, `null` nor absent.
pub fn notification_body_json(input: &str) -> Result<String, String> {
    let protocol = || "protocol".to_string();
    let value: Value = serde_json::from_str(input).map_err(|_| protocol())?;
    if !value.is_object() {
        return Err(protocol());
    }
    let content = match value.get("content") {
        None | Some(Value::Null) => "",
        Some(Value::String(text)) => text.as_str(),
        Some(_) => return Err(protocol()),
    };
    Ok(serde_json::json!({ "body": notification_body_text(content) }).to_string())
}

#[cfg(test)]
#[path = "notification_body_tests.rs"]
mod tests;
