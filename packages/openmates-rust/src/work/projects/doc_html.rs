//! Cleaning and sanitizing the HTML of a manually edited document embed
//! (shared core; the Apple document editor and later shells call it before a
//! save). Mirrors web `cleanEditedHtml` (`docsEditorHtml.ts`) and
//! `sanitizeDocumentHtml` (`docsEmbedContent.ts`): contenteditable output is
//! normalised to the tags the viewer renders, then an allowlist sanitizer
//! (ammonia) removes everything else.
//! spec: specifications/features/doc-editor (doc-editor.edit.rich-text),
//! specifications/features/embed-user-edits (edit.next-version).

use ammonia::Builder;
use regex::{Captures, Regex};
use std::collections::HashSet;
use std::sync::LazyLock;

/// Tags the document viewer renders (web `SANITIZE_CONFIG.ALLOWED_TAGS`).
const ALLOWED_TAGS: &[&str] = &[
    "h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre", "code", "ul", "ol", "li",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col", "strong",
    "em", "b", "i", "u", "s", "del", "ins", "mark", "sub", "sup", "small", "abbr", "cite", "dfn",
    "kbd", "samp", "var", "a", "br", "hr", "img", "article", "section", "header", "footer", "nav",
    "aside", "main", "figure", "figcaption", "details", "summary", "dl", "dt", "dd", "div",
    "span",
];

/// Attributes kept on every allowed tag (web `ALLOWED_ATTR`). `target` and
/// `rel` are absent on purpose: the sanitizer forces them on links itself.
const ALLOWED_ATTRS: &[&str] = &[
    "href",
    "title",
    "src",
    "alt",
    "width",
    "height",
    "colspan",
    "rowspan",
    "scope",
    "role",
    "aria-label",
    "aria-describedby",
    "aria-hidden",
    "id",
    "class",
    "lang",
    "dir",
    "data-embed-ref",
    "data-display-text",
    "data-wiki-title",
    "data-wikidata-id",
    "data-thumbnail-url",
    "data-description",
];

const BLOCK_IN_P: &[&str] = &[
    "ul",
    "ol",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "blockquote",
    "table",
];
const VOID_TAGS: &[&str] = &["br", "hr", "img", "col"];

static EMBED_ANCHOR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<a\s[^>]*href=["']embed:([^"']+)["'][^>]*>(.*?)</a>"#).expect("regex")
});
static WIKI_ANCHOR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<a\s[^>]*href=["']wiki:([^"']+)["'][^>]*>(.*?)</a>"#).expect("regex")
});
static EMBED_MARKDOWN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[([^\]]*)\]\(embed:([^)]+)\)").expect("regex"));
static WIKI_MARKDOWN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[([^\]\n]*)\]\(wiki:((?:[^()\n]|\([^()\n]*\))+?)\)").expect("regex")
});
static TAG_STRIP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").expect("regex"));

fn escape_attr(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Placeholder span for an embed link; the viewer hydrates it into an inline
/// embed link. Focus fragments (`#L3`, `#text=`) are not in the allowlist, so
/// only the clean reference is kept, as on web.
fn embed_span(raw_ref: &str, display: &str) -> String {
    let clean_ref = raw_ref.split('#').next().unwrap_or(raw_ref);
    let shown = if display.trim().is_empty() {
        clean_ref
    } else {
        display
    };
    format!(
        "<span class=\"embed-inline-placeholder\" data-embed-ref=\"{}\" data-display-text=\"{}\">{}</span>",
        escape_attr(clean_ref),
        escape_attr(shown),
        escape_attr(shown)
    )
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%' && i + 2 < bytes.len())
            .then(|| std::str::from_utf8(&bytes[i + 1..i + 3]).ok())
            .flatten()
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match hex {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_owned())
}

fn wiki_span(raw_title: &str, display: &str) -> String {
    let title = percent_decode(raw_title);
    let shown = if display.is_empty() {
        title.replace('_', " ")
    } else {
        display.to_owned()
    };
    format!(
        "<span class=\"wiki-inline-placeholder\" data-wiki-title=\"{}\" data-display-text=\"{}\">{}</span>",
        escape_attr(&title),
        escape_attr(&shown),
        escape_attr(&shown)
    )
}

/// Turn `embed:` / `wiki:` links into placeholder spans before sanitizing,
/// because the sanitizer would drop their non-standard protocols.
fn convert_link_placeholders(html: &str) -> String {
    let text_of = |inner: &str| TAG_STRIP.replace_all(inner, "").trim().to_owned();
    let step = EMBED_ANCHOR.replace_all(html, |c: &Captures| embed_span(&c[1], &text_of(&c[2])));
    let step = WIKI_ANCHOR.replace_all(&step, |c: &Captures| wiki_span(&c[1], &text_of(&c[2])));
    let step = EMBED_MARKDOWN.replace_all(&step, |c: &Captures| embed_span(&c[2], &c[1]));
    WIKI_MARKDOWN
        .replace_all(&step, |c: &Captures| wiki_span(&c[2], &c[1]))
        .into_owned()
}

fn sanitizer() -> Builder<'static> {
    let mut builder = Builder::default();
    builder
        .tags(ALLOWED_TAGS.iter().copied().collect::<HashSet<_>>())
        .tag_attributes(Default::default())
        .generic_attributes(ALLOWED_ATTRS.iter().copied().collect::<HashSet<_>>())
        .link_rel(Some("noopener noreferrer"))
        .set_tag_attribute_value("a", "target", "_blank")
        .add_url_schemes(["data"])
        .attribute_filter(|element, attribute, value| {
            data_uri_allowed(element, attribute, value).then(|| value.into())
        });
    builder
}

/// Inline images stay (DOMPurify keeps `data:` image sources on `<img>`); any other
/// `data:` URL is dropped. Non-`data:` values pass unchanged.
fn data_uri_allowed(element: &str, attribute: &str, value: &str) -> bool {
    let lower = value.trim_start().to_ascii_lowercase();
    if !lower.starts_with("data:") {
        return true;
    }
    element == "img" && attribute == "src" && lower.starts_with("data:image/") && !lower.starts_with("data:image/svg")
}

/// Sanitize document HTML with the viewer's allowlist: only the allowed tags
/// and attributes survive, scripts, event handlers and unknown or script URL
/// protocols are removed, `embed:`/`wiki:` links become placeholder spans and
/// every `<a>` gets `target="_blank" rel="noopener noreferrer"`.
/// Mirrors web `sanitizeDocumentHtml`; an empty input gives an empty string.
pub fn sanitize_document_html(html: &str) -> String {
    if html.is_empty() {
        return String::new();
    }
    sanitizer()
        .clean(&convert_link_placeholders(html))
        .to_string()
}

/// A node of the small tree the clean step edits (sanitizer output is
/// well-formed, so a plain tag scan is reliable).
enum Node {
    Text(String),
    Element {
        name: String,
        attrs: String,
        children: Vec<Node>,
    },
}

/// Visible text, grouped in document order without rendering or loading links.
#[cfg(all(feature = "sandbox-host", not(target_arch = "wasm32")))]
pub(super) fn searchable_paragraphs(html: &str) -> Vec<String> {
    fn finish(text: &mut String, paragraphs: &mut Vec<String>) {
        let visible = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if !visible.is_empty() {
            paragraphs.push(visible);
        }
        text.clear();
    }

    fn collect(nodes: &[Node], text: &mut String, paragraphs: &mut Vec<String>) {
        for node in nodes {
            match node {
                Node::Text(value) => text.push_str(
                    &value
                        .replace("&nbsp;", " ")
                        .replace("&lt;", "<")
                        .replace("&gt;", ">")
                        .replace("&quot;", "\"")
                        .replace("&#39;", "'")
                        .replace("&amp;", "&"),
                ),
                Node::Element { name, .. } if name == "br" => text.push(' '),
                Node::Element { name, children, .. } => {
                    let block = matches!(
                        name.as_str(),
                        "p" | "h1"
                            | "h2"
                            | "h3"
                            | "h4"
                            | "h5"
                            | "h6"
                            | "li"
                            | "blockquote"
                            | "pre"
                            | "th"
                            | "td"
                            | "caption"
                            | "div"
                            | "figcaption"
                    );
                    if block {
                        finish(text, paragraphs);
                    }
                    collect(children, text, paragraphs);
                    if block {
                        finish(text, paragraphs);
                    }
                }
            }
        }
    }

    let mut paragraphs = Vec::new();
    let mut text = String::new();
    let nodes = parse_nodes(&sanitize_document_html(html));
    collect(&nodes, &mut text, &mut paragraphs);
    finish(&mut text, &mut paragraphs);
    paragraphs
}

fn parse_nodes(html: &str) -> Vec<Node> {
    let mut stack: Vec<(String, String, Vec<Node>)> = vec![(String::new(), String::new(), vec![])];
    let mut rest = html;
    while !rest.is_empty() {
        let Some(open) = rest.find('<') else {
            push_node(&mut stack, Node::Text(rest.to_owned()));
            break;
        };
        if open > 0 {
            push_node(&mut stack, Node::Text(rest[..open].to_owned()));
        }
        rest = &rest[open..];
        let end = tag_end(rest);
        let inner = &rest[1..end];
        rest = &rest[(end + 1).min(rest.len())..];
        if let Some(name) = inner.strip_prefix('/') {
            close_to(&mut stack, name.trim());
            continue;
        }
        let name_len = inner
            .find(|c: char| c.is_whitespace() || c == '/')
            .unwrap_or(inner.len());
        let name = inner[..name_len].to_ascii_lowercase();
        let attrs = inner[name_len..].trim_end_matches('/').to_owned();
        if VOID_TAGS.contains(&name.as_str()) {
            push_node(
                &mut stack,
                Node::Element {
                    name,
                    attrs,
                    children: vec![],
                },
            );
        } else {
            stack.push((name, attrs, vec![]));
        }
    }
    while stack.len() > 1 {
        let open = stack.last().map(|top| top.0.clone()).unwrap_or_default();
        close_to(&mut stack, &open);
    }
    stack.pop().map(|(_, _, nodes)| nodes).unwrap_or_default()
}

/// Index of the `>` that ends the tag at the start of `s`, skipping quoted
/// attribute values.
fn tag_end(s: &str) -> usize {
    let mut quote = None;
    for (i, c) in s.char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => return i,
            _ => {}
        }
    }
    s.len().saturating_sub(1)
}

fn push_node(stack: &mut [(String, String, Vec<Node>)], node: Node) {
    if let Some(top) = stack.last_mut() {
        top.2.push(node);
    }
}

fn close_to(stack: &mut Vec<(String, String, Vec<Node>)>, name: &str) {
    if !stack.iter().skip(1).any(|(open, _, _)| open == name) {
        return;
    }
    while stack.len() > 1 {
        let Some((open, attrs, children)) = stack.pop() else {
            return;
        };
        let done = open == name;
        push_node(
            stack,
            Node::Element {
                name: open,
                attrs,
                children,
            },
        );
        if done {
            return;
        }
    }
}

fn write_nodes(nodes: &[Node], out: &mut String) {
    for node in nodes {
        match node {
            Node::Text(text) => out.push_str(text),
            Node::Element {
                name,
                attrs,
                children,
            } => {
                out.push('<');
                out.push_str(name);
                out.push_str(attrs);
                out.push('>');
                if !VOID_TAGS.contains(&name.as_str()) {
                    write_nodes(children, out);
                    out.push_str("</");
                    out.push_str(name);
                    out.push('>');
                }
            }
        }
    }
}

/// True when the attribute text carries a `data-*` attribute (embed and wiki
/// placeholders), which must survive span unwrapping.
fn has_data_attr(attrs: &str) -> bool {
    let mut in_quote: Option<char> = None;
    let mut word = String::new();
    for c in attrs.chars().chain(std::iter::once(' ')) {
        match in_quote {
            Some(q) => {
                if c == q {
                    in_quote = None;
                }
            }
            None if c == '"' || c == '\'' => in_quote = Some(c),
            None if c.is_whitespace() || c == '=' => {
                if word.starts_with("data-") {
                    return true;
                }
                word.clear();
            }
            None => word.push(c),
        }
    }
    false
}

/// Normalise tags bottom-up like web: unwrap non-meaningful spans, rename
/// `b`/`i`/`div` to `strong`/`em`/`p`.
fn normalize_tags(nodes: Vec<Node>) -> Vec<Node> {
    let mut out = Vec::new();
    for node in nodes {
        match node {
            Node::Element {
                name,
                attrs,
                children,
            } => {
                let children = normalize_tags(children);
                if name == "span" && !has_data_attr(&attrs) {
                    out.extend(children);
                    continue;
                }
                let name = match name.as_str() {
                    "b" => "strong".to_owned(),
                    "i" => "em".to_owned(),
                    "div" => "p".to_owned(),
                    _ => name,
                };
                out.push(Node::Element {
                    name,
                    attrs,
                    children,
                });
            }
            text => out.push(text),
        }
    }
    out
}

fn text_is_blank(nodes: &[Node]) -> bool {
    nodes.iter().all(|node| match node {
        Node::Text(text) => text.replace("&nbsp;", "\u{a0}").trim().is_empty(),
        Node::Element { children, .. } => text_is_blank(children),
    })
}

fn has_descendant(nodes: &[Node], names: &[&str]) -> bool {
    nodes.iter().any(|node| match node {
        Node::Element { name, children, .. } => {
            names.contains(&name.as_str()) || has_descendant(children, names)
        }
        Node::Text(_) => false,
    })
}

/// Paragraph rules, in document order: unwrap a `p` that contains block
/// elements, drop a blank `p` without `img`/`br`, drop a blank `p` whose only
/// child is a `br`.
fn fix_paragraphs(nodes: Vec<Node>) -> Vec<Node> {
    let mut out = Vec::new();
    for node in nodes {
        match node {
            Node::Element {
                name,
                attrs,
                children,
            } if name == "p" => {
                if has_descendant(&children, BLOCK_IN_P) {
                    out.extend(fix_paragraphs(children));
                    continue;
                }
                let blank = text_is_blank(&children);
                let only_br = children.len() == 1
                    && matches!(&children[0], Node::Element { name, .. } if name == "br");
                if blank && (!has_descendant(&children, &["img", "br"]) || only_br) {
                    continue;
                }
                out.push(Node::Element {
                    name,
                    attrs,
                    children: fix_paragraphs(children),
                });
            }
            Node::Element {
                name,
                attrs,
                children,
            } => out.push(Node::Element {
                name,
                attrs,
                children: fix_paragraphs(children),
            }),
            text => out.push(text),
        }
    }
    out
}

/// Normalise contenteditable output and sanitize it; returns the HTML to
/// store as the edited document's `html` (spec `embed-user-edits`,
/// `edit.next-version`). Drops `style`, unwraps `font` and spans without
/// `data-*` attributes, renames `b`/`i`/`div` to `strong`/`em`/`p`, unwraps
/// paragraphs that contain blocks and removes empty paragraphs.
/// Mirrors web `cleanEditedHtml`.
pub fn clean_edited_document_html(html: &str) -> String {
    // The first sanitize pass already drops `style` attributes and unwraps
    // `font` (not allowlisted); doing it before the tree edit keeps the
    // tree parser away from untrusted markup.
    let first = sanitize_document_html(html);
    let tree = fix_paragraphs(normalize_tags(parse_nodes(&first)));
    let mut cleaned = String::new();
    write_nodes(&tree, &mut cleaned);
    sanitize_document_html(&cleaned).trim().to_owned()
}

#[cfg(test)]
#[path = "doc_html_tests.rs"]
mod doc_html_tests;
