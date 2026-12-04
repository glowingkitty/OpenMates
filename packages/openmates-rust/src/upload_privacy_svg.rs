//! Native SVG metadata removal (npm `@repo/upload-privacy` images.ts `svg`).
//! Same rules as the TypeScript DOM walk: comments, processing instructions
//! (including the XML declaration) and SVG `<metadata>` are removed; elements
//! and attributes in foreign namespaces (editor data such as Inkscape or
//! Sodipodi) are removed unless they carry a file-name/path attribute or sit in
//! a `<foreignObject>`; embedded raster `data:image/...` hrefs are stripped of
//! their own metadata. DTD/ENTITY declarations and malformed XML are refused.
//! Instead of re-serializing a DOM, removals are spliced out of the original
//! text by byte range, so everything that stays is byte-identical.
use super::images::{ImageStrip, Malformed, strip_image_metadata};
use base64::Engine;
use std::ops::Range;

const SVG_NS: &str = "http://www.w3.org/2000/svg";
const XLINK_NS: &str = "http://www.w3.org/1999/xlink";

/// npm `filenameOrPathAttribute` (case-insensitive) on an attribute local name.
fn filename_or_path(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    const PARTS: [&str; 12] = [
        "filename",
        "file-name",
        "filepath",
        "file-path",
        "pathname",
        "path-name",
        "docname",
        "doc-name",
        "docbase",
        "doc-base",
        "directory",
        "folder",
    ];
    if PARTS.iter().any(|p| lower.contains(p)) || lower == "href" || lower == "src" {
        return true;
    }
    lower
        .strip_suffix("path")
        .is_some_and(|head| head.is_empty() || head.ends_with(['-', '_', ':']))
}

fn has_filename_or_path(node: roxmltree::Node) -> bool {
    node.descendants()
        .filter(|n| n.is_element())
        .any(|n| n.attributes().any(|a| filename_or_path(a.name())))
}

/// Strip a nested raster data URI; `Ok(None)` keeps the value unchanged.
fn scrub_data_image(value: &str) -> Result<Option<String>, Malformed> {
    let Some(rest) = value.strip_prefix("data:") else {
        return Ok(None);
    };
    let Some((mime, payload)) = rest.split_once(";base64,") else {
        return Ok(None);
    };
    let mime_lower = mime.to_ascii_lowercase();
    let supported = [
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
        "image/gif",
        "image/bmp",
    ];
    if !supported.contains(&mime_lower.as_str())
        || payload.is_empty()
        || !payload
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    {
        return Ok(None);
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|_| Malformed)?;
    match strip_image_metadata(&decoded, &mime_lower) {
        ImageStrip::Stripped(Ok(Some(cleaned))) => Ok(Some(format!(
            "data:{mime_lower};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(cleaned)
        ))),
        ImageStrip::Stripped(Err(error)) => Err(error),
        _ => Ok(None),
    }
}

enum Edit {
    Remove(Range<usize>),
    Replace(Range<usize>, String),
}

fn clean(
    node: roxmltree::Node,
    in_foreign_object: bool,
    edits: &mut Vec<Edit>,
) -> Result<(), Malformed> {
    for child in node.children() {
        if child.is_comment() || child.is_pi() {
            edits.push(Edit::Remove(child.range()));
        } else if child.is_element() {
            let ns = child.tag_name().namespace();
            let local = child.tag_name().name();
            // The root is the document itself (npm walks its children), so it
            // is never removed, even without the SVG namespace.
            let is_root = child == child.document().root_element();
            if is_root {
                clean(child, in_foreign_object, edits)?;
            } else if ns == Some(SVG_NS) && local == "metadata" {
                edits.push(Edit::Remove(child.range()));
            } else if !in_foreign_object && ns != Some(SVG_NS) && !has_filename_or_path(child) {
                edits.push(Edit::Remove(child.range()));
            } else {
                let foreign = in_foreign_object || (ns == Some(SVG_NS) && local == "foreignObject");
                clean(child, foreign, edits)?;
            }
        }
    }
    if !node.is_element() {
        return Ok(());
    }
    for attr in node.attributes() {
        let ns = attr.namespace();
        let foreign_ns = ns.is_some_and(|ns| ns != SVG_NS && ns != XLINK_NS);
        if !in_foreign_object && foreign_ns && !filename_or_path(attr.name()) {
            edits.push(Edit::Remove(attr.range()));
        } else if attr.name() == "href" && attr.value().starts_with("data:image/") {
            if let Some(cleaned) = scrub_data_image(attr.value())? {
                edits.push(Edit::Replace(attr.range_value(), cleaned));
            }
        }
    }
    Ok(())
}

/// The XML declaration is a processing instruction in the npm DOM, so it is removed too.
fn xml_declaration(text: &str) -> Option<Range<usize>> {
    let start = text.len() - text.trim_start().len();
    text[start..]
        .starts_with("<?xml")
        .then(|| text[start..].find("?>").map(|end| start..start + end + 2))
        .flatten()
}

/// Remove identifying metadata from SVG bytes (see module doc).
///
/// # Errors
/// [`Malformed`] for non-UTF-8 input, DTD/ENTITY declarations, malformed XML,
/// a non-`svg` root or a malformed embedded raster.
pub fn svg(bytes: &[u8]) -> Result<Vec<u8>, Malformed> {
    let text = std::str::from_utf8(bytes).map_err(|_| Malformed)?;
    // TextDecoder drops a leading BOM.
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let lower = text.to_ascii_lowercase();
    if lower.match_indices("<!").any(|(i, _)| {
        let rest = lower[i + 2..].trim_start();
        rest.starts_with("doctype") || rest.starts_with("entity")
    }) {
        return Err(Malformed);
    }
    let document = roxmltree::Document::parse(text).map_err(|_| Malformed)?;
    if document.root_element().tag_name().name() != "svg" {
        return Err(Malformed);
    }
    let mut edits = Vec::new();
    if let Some(range) = xml_declaration(text) {
        edits.push(Edit::Remove(range));
    }
    clean(document.root(), false, &mut edits)?;
    let start = |e: &Edit| match e {
        Edit::Remove(r) | Edit::Replace(r, _) => r.start,
    };
    edits.sort_by_key(start);
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    for edit in &edits {
        let (range, replacement) = match edit {
            Edit::Remove(r) => (r, ""),
            Edit::Replace(r, value) => (r, value.as_str()),
        };
        // Ranges never overlap: removed subtrees are not visited further.
        if range.start < cursor {
            return Err(Malformed);
        }
        out.push_str(&text[cursor..range.start]);
        out.push_str(replacement);
        cursor = range.end;
    }
    out.push_str(&text[cursor..]);
    Ok(out.into_bytes())
}

#[cfg(test)]
#[path = "upload_privacy_svg_tests.rs"]
mod tests;
