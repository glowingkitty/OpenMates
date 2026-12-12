//! The text of a Project code file inside its stored embed content (shared
//! core, native and web Worker). A hosted file's head content is an object
//! (`type: "code"` or `"code-code"`, `code` or legacy `content`, `filename`, `language`,
//! `version_number`, `status`, `line_count`) stored as TOON or JSON, while the
//! hosted writer (`work::projects::hosted::job`) keeps only the text in the
//! version history. A web edit stores the whole object as its history
//! snapshot, so a replayed version can come in either form. Mirrors npm
//! `parseEmbedContentObject` / `textContent`.
//! spec: specifications/features/projects (projects.history.native-commits).

use crate::{Error, Result};
use serde_json::{Value, json};
use zeroize::Zeroizing;

#[cfg(not(target_arch = "wasm32"))]
use crate::client::upload::toon_encode;
// `upload` is native-only (file IO); the encoder itself is pure, so the web
// build compiles the same file here.
#[cfg(target_arch = "wasm32")]
#[allow(dead_code)] // Only `encode_fields` is used by this module; the rest serves `upload`.
#[path = "../../client/toon_encode.rs"]
mod toon_encode;

/// The top-level fields of stored embed content, in stored order: JSON text
/// first (npm `toonEncodeContent` falls back to JSON when TOON cannot encode a
/// value), else TOON. `None` when the content is not an object.
pub(crate) fn decode_content_fields(plain: &str) -> Option<Vec<(String, Value)>> {
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(plain) {
        return Some(map.into_iter().collect());
    }
    match crate::toon_decode::decode(plain).ok()? {
        crate::toon_decode::ToonValue::Object(object) => Some(
            object
                .entries()
                .iter()
                .map(|(key, value)| (key.clone(), value.to_json_value()))
                .collect(),
        ),
        _ => None,
    }
}

/// The name of the text field: `code`, or a legacy `content` string when the
/// object has no `code` (TS `code === undefined && typeof content === "string"`).
fn text_field(fields: &[(String, Value)]) -> &'static str {
    let has = |name: &str| fields.iter().any(|(key, _)| key == name);
    let content_is_text = fields
        .iter()
        .any(|(key, value)| key == "content" && value.is_string());
    if !has("code") && content_is_text {
        "content"
    } else {
        "code"
    }
}

/// JS `content.split("\n").length`.
pub(crate) fn line_count(content: &str) -> usize {
    content.matches('\n').count() + 1
}

/// The file text of one replayed version. A history row holds either the
/// text itself (hosted writer) or the whole code object (web edit); only an
/// object with a stored code embed type and a string text field counts as
/// the latter, so a JSON source file such as package.json stays text.
pub(crate) fn version_text(replayed: Zeroizing<String>) -> Zeroizing<String> {
    let Some(fields) = decode_content_fields(&replayed) else {
        return replayed;
    };
    let is_code = fields.iter().any(|(key, value)| {
        key == "type" && matches!(value.as_str(), Some("code" | "code-code" | "code_code"))
    });
    let field = text_field(&fields);
    let text = fields
        .iter()
        .find(|(key, _)| key == field)
        .and_then(|(_, value)| value.as_str());
    match (is_code, text) {
        (true, Some(text)) => Zeroizing::new(text.to_owned()),
        _ => replayed,
    }
}

/// The head content of version `version` that holds `text`: the current head
/// object with its text field, `version_number`, `status` and `line_count`
/// replaced, in the field order the hosted writer keeps (`{...current, code}`).
///
/// # Errors
/// `Protocol` when the head content is not an object; the TOON encoder's
/// errors.
pub(crate) fn content_with_text(
    head_plain: &str,
    text: &str,
    version: u64,
) -> Result<Zeroizing<String>> {
    let mut fields = decode_content_fields(head_plain).ok_or(Error::Protocol)?;
    let field = text_field(&fields);
    for (key, value) in [
        (field, json!(text)),
        ("version_number", json!(version)),
        ("status", json!("finished")),
        ("line_count", json!(line_count(text))),
    ] {
        match fields.iter_mut().find(|(existing, _)| existing == key) {
            Some(entry) => entry.1 = value,
            None => fields.push((key.to_owned(), value)),
        }
    }
    let ordered: Vec<(&str, Value)> = fields
        .iter()
        .map(|(key, value)| (key.as_str(), value.clone()))
        .collect();
    toon_encode::encode_fields(&ordered).map(Zeroizing::new)
}

/// Lines of an edited code file as the web code editor counts them
/// (`countCodeLines` in `codeEmbedContent.ts`): CR/CRLF as LF, one trailing
/// newline ignored, empty text is 0.
fn edited_line_count(code: &str) -> usize {
    let normalized = code.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.strip_suffix('\n').unwrap_or(&normalized);
    if trimmed.is_empty() {
        0
    } else {
        trimmed.split('\n').count()
    }
}

/// The head content a user edit of a code embed saves as version `version`
/// (`spec: specifications/features/embed-user-edits`, `edit.next-version`):
/// the current content object (`head_plain`, TOON or JSON) with `code`,
/// `line_count`, `content_hash` (SHA-256 hex of the code) and
/// `version_number` replaced, other fields kept in stored order, TOON-encoded.
/// Mirrors web `CodeEmbedFullscreen.svelte` `saveEdit` + `saveContentEdit`;
/// the core commit then version-checks and encrypts it.
///
/// # Errors
/// `Protocol` when the head content is not an object; the TOON encoder's
/// errors.
pub fn code_edit_content(head_plain: &str, code: &str, version: u64) -> Result<Zeroizing<String>> {
    let mut fields = decode_content_fields(head_plain).ok_or(Error::Protocol)?;
    for (key, value) in [
        ("code", json!(code)),
        ("line_count", json!(edited_line_count(code))),
        ("content_hash", json!(super::content_hash(code))),
        ("version_number", json!(version)),
    ] {
        match fields.iter_mut().find(|(existing, _)| existing == key) {
            Some(entry) => entry.1 = value,
            None => fields.push((key.to_owned(), value)),
        }
    }
    let ordered: Vec<(&str, Value)> = fields
        .iter()
        .map(|(key, value)| (key.as_str(), value.clone()))
        .collect();
    toon_encode::encode_fields(&ordered).map(Zeroizing::new)
}

/// The head content a user edit of a slides deck saves as version `version`
/// (web `deckVersionContent` + `status: "finished"`): the current content
/// object (`head_plain`, TOON or JSON) with `slides_markup`, `title`,
/// `slide_count`, `aspect`, `version_number` and `status` set, other fields
/// kept in stored order, TOON-encoded. Title, count and aspect come from the
/// normalised `markup`.
///
/// # Errors
/// `Protocol` when the head content is not an object; `Invalid` when the
/// markup is not a normalised deck; the TOON encoder's errors.
pub fn deck_edit_content(head_plain: &str, markup: &str, version: u64) -> Result<Zeroizing<String>> {
    let mut fields = decode_content_fields(head_plain).ok_or(Error::Protocol)?;
    let model = crate::client::shared_items::parse_deck_markup(markup)
        .map_err(|error| Error::Invalid(error.code()))?;
    upsert(
        &mut fields,
        vec![
            ("slides_markup", json!(markup)),
            ("title", json!(model.title)),
            ("slide_count", json!(model.slides.len())),
            ("aspect", json!(model.aspect.as_str())),
            ("version_number", json!(version)),
            ("status", json!("finished")),
        ],
    );
    encode_all(&fields)
}

/// Set `names` on `fields` in order: replace in place, else append.
fn upsert(fields: &mut Vec<(String, Value)>, entries: Vec<(&str, Value)>) {
    for (key, value) in entries {
        match fields.iter_mut().find(|(existing, _)| existing == key) {
            Some(entry) => entry.1 = value,
            None => fields.push((key.to_owned(), value)),
        }
    }
}

fn encode_all(fields: &[(String, Value)]) -> Result<Zeroizing<String>> {
    let ordered: Vec<(&str, Value)> = fields
        .iter()
        .map(|(key, value)| (key.as_str(), value.clone()))
        .collect();
    toon_encode::encode_fields(&ordered).map(Zeroizing::new)
}

/// JS `String.prototype.trim` whitespace (Unicode whitespace plus BOM).
fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// Cells of one table line between its optional outer pipes (web
/// `parseTableRow` width and `setMarkdownTableCell` inner split).
pub(super) fn table_line_cells(line: &str) -> Vec<String> {
    let trimmed = js_trim(line);
    let has_lead = trimmed.starts_with('|');
    let has_trail = trimmed.ends_with('|') && trimmed.len() > 1;
    let start = usize::from(has_lead);
    let end = if has_trail { trimmed.len() - 1 } else { trimmed.len() };
    let inner = if start <= end { &trimmed[start..end] } else { "" };
    inner.split('|').map(|cell| js_trim(cell).to_owned()).collect()
}

/// `table` with one data cell replaced by `value`
/// (`spec: specifications/features/embed-user-edits`, `edit.next-version`).
/// Exact port of web `setMarkdownTableCell`: `data_row` is 0-based after the
/// header and separator lines, short rows are padded to the header width, the
/// edited line is rewritten as `| a | b |`, every other line stays verbatim.
///
/// # Errors
/// `Invalid` when `value` contains `|` or a line break, or the row or column
/// is outside the table.
pub fn set_markdown_table_cell(
    table: &str,
    data_row: usize,
    col: usize,
    value: &str,
) -> Result<String> {
    if value.contains('|') || value.contains('\n') {
        return Err(Error::Invalid("Cell values cannot contain pipes or line breaks"));
    }
    let mut lines: Vec<String> = table.split('\n').map(str::to_owned).collect();
    let table_lines: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| !js_trim(line).is_empty() && line.contains('|'))
        .map(|(index, _)| index)
        .collect();
    let line_index = *table_lines
        .get(data_row.saturating_add(2))
        .ok_or(Error::Invalid("Row is outside the table"))?;
    let mut cells = table_line_cells(&lines[line_index]);
    let width = table_line_cells(&lines[table_lines[0]]).len();
    while cells.len() < width {
        cells.push(String::new());
    }
    if col >= width {
        return Err(Error::Invalid("Column is outside the table"));
    }
    cells[col] = js_trim(value).to_owned();
    lines[line_index] = format!("| {} |", cells.join(" | "));
    Ok(lines.join("\n"))
}

/// The head content a user edit of one sheet cell saves as version `version`
/// (`spec: specifications/features/embed-user-edits`, `edit.next-version`):
/// the current object with the markdown table (`table`, else `code`) edited by
/// [`set_markdown_table_cell`], `table` set, `code` mirrored only when the
/// object has a `code` string, and `version_number` replaced; other fields
/// keep their order. Mirrors web `SheetEmbedFullscreen.svelte` `saveRevision`.
///
/// # Errors
/// `Protocol` when the head is not an object or holds no table text;
/// `Invalid` for a bad cell (see [`set_markdown_table_cell`]); encoder errors.
pub fn sheet_cell_edit_content(
    head_plain: &str,
    data_row: usize,
    col: usize,
    value: &str,
    version: u64,
) -> Result<Zeroizing<String>> {
    let mut fields = decode_content_fields(head_plain).ok_or(Error::Protocol)?;
    let text_of = |name: &str| {
        fields
            .iter()
            .find(|(key, _)| key == name)
            .and_then(|(_, value)| value.as_str())
            .map(str::to_owned)
    };
    let current = text_of("table").or_else(|| text_of("code")).ok_or(Error::Protocol)?;
    let has_code = text_of("code").is_some();
    let table = set_markdown_table_cell(&current, data_row, col, value)?;
    let mut entries = vec![("table", json!(table))];
    if has_code {
        entries.push(("code", json!(table)));
    }
    entries.push(("version_number", json!(version)));
    upsert(&mut fields, entries);
    encode_all(&fields)
}

/// Web `stripHtmlTags` (`docsEmbedContent.ts`): comments dropped, tags become
/// a space, common entities decoded, whitespace collapsed.
fn strip_html_tags(html: &str) -> String {
    let mut text = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find("<!--") {
        match rest[start + 4..].find("-->") {
            Some(end) => {
                text.push_str(&rest[..start]);
                rest = &rest[start + 4 + end + 3..];
            }
            None => break,
        }
    }
    text.push_str(rest);
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('>') {
            Some(end) if end > 0 => {
                out.push(' ');
                rest = &after[end + 1..];
            }
            _ => {
                out.push('<');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    let decoded = out
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&nbsp;", " ");
    decoded
        .split(|c: char| c.is_whitespace() || c == '\u{feff}')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Web `countDocWords`: words of the tag-stripped text.
fn count_doc_words(html: &str) -> usize {
    strip_html_tags(html)
        .split(' ')
        .filter(|word| !word.is_empty())
        .count()
}

/// The head content a user edit of a document saves as version `version`
/// (`spec: specifications/features/embed-user-edits`, `edit.next-version`):
/// the current object without the artifacts of the old text
/// (`screenshot_s3_keys`, `preview_page_urls`, `docx_s3_key`, `pdf_s3_key`,
/// `aes_key`, `docx_model`, `page_count`), with `html`, `word_count` and
/// `version_number` set. Mirrors web `buildEditedContent`.
///
/// # Errors
/// `Protocol` when the head content is not an object; encoder errors.
pub fn doc_edit_content(head_plain: &str, html: &str, version: u64) -> Result<Zeroizing<String>> {
    const STALE: [&str; 7] = [
        "screenshot_s3_keys",
        "preview_page_urls",
        "docx_s3_key",
        "pdf_s3_key",
        "aes_key",
        "docx_model",
        "page_count",
    ];
    let mut fields = decode_content_fields(head_plain).ok_or(Error::Protocol)?;
    fields.retain(|(key, _)| !STALE.contains(&key.as_str()));
    upsert(
        &mut fields,
        vec![
            ("html", json!(html)),
            ("word_count", json!(count_doc_words(html))),
            ("version_number", json!(version)),
        ],
    );
    encode_all(&fields)
}

#[cfg(test)]
#[path = "file_text_content_tests.rs"]
mod file_text_content_tests;
