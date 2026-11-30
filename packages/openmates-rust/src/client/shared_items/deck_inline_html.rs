//! Turns the innerHTML of a contenteditable slides text box back into the deck's inline
//! markup (`b i u s br ul ol li`, escaped text). Port of web `editableToMarkup`
//! (`slidesEditorText.ts`): browser tags map through the alias table, lines the browser
//! starts with Enter (`div`, `p`) become `<br/>`, unknown tags keep their children, a
//! trailing `<br/>` is dropped. An allowlist sanitizer (ammonia) first removes every other
//! tag, attribute, script and style, so the scan below reads well-formed output only.
//! spec: specifications/features/slides (slides.editor.direct-manipulation).

use ammonia::Builder;
use std::collections::HashSet;

/// Tags kept by the sanitizer: the alias keys plus line wrappers and `br`.
const KEPT_TAGS: &[&str] = &[
    "b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "ul", "ol", "li", "div", "p", "br",
];

/// Inline tag a browser tag maps to (web `TAG_ALIASES`).
fn alias(tag: &str) -> Option<&'static str> {
    Some(match tag {
        "b" | "strong" => "b",
        "i" | "em" => "i",
        "u" | "ins" => "u",
        "s" | "strike" | "del" => "s",
        "ul" => "ul",
        "ol" => "ol",
        "li" => "li",
        _ => return None,
    })
}

/// Text as the core markup wants it: `&`, `<`, `>` escaped (the sanitizer output already
/// is), non-breaking spaces turned into plain spaces.
fn text_markup(text: &str) -> String {
    text.replace("&nbsp;", " ").replace('\u{a0}', " ")
}

/// Inline markup of the edited content; a trailing `<br/>` is dropped and the result trimmed.
#[must_use]
pub fn deck_inline_markup_from_html(html: &str) -> String {
    let mut builder = Builder::default();
    builder
        .tags(KEPT_TAGS.iter().copied().collect::<HashSet<_>>())
        .tag_attributes(Default::default())
        .generic_attributes(HashSet::new())
        .clean_content_tags(["script", "style"].into_iter().collect());
    let clean = builder.clean(html).to_string();

    let mut out: Vec<String> = Vec::new();
    let mut rest = clean.as_str();
    while !rest.is_empty() {
        let Some(open) = rest.find('<') else {
            out.push(text_markup(rest));
            break;
        };
        if open > 0 {
            out.push(text_markup(&rest[..open]));
        }
        let Some(close) = rest[open..].find('>') else {
            break;
        };
        let token = &rest[open + 1..open + close];
        rest = &rest[open + close + 1..];
        let closing = token.starts_with('/');
        let name = token
            .trim_start_matches('/')
            .trim_end_matches('/')
            .trim()
            .to_ascii_lowercase();
        if name == "br" {
            out.push("<br/>".to_owned());
        } else if name == "div" || name == "p" {
            if !closing && out.last().is_some_and(|last| last != "<br/>") {
                out.push("<br/>".to_owned());
            }
        } else if let Some(tag) = alias(&name) {
            out.push(if closing {
                format!("</{tag}>")
            } else {
                format!("<{tag}>")
            });
        }
    }
    while out.last().is_some_and(|last| last == "<br/>") {
        out.pop();
    }
    out.concat().trim().to_owned()
}
