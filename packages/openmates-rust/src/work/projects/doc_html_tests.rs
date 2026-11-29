//! Document HTML cleaning and sanitizing: the web `cleanEditedHtml` and
//! `sanitizeDocumentHtml` behaviours the Apple editor relies on.

use super::*;

#[test]
fn removes_scripts_handlers_and_javascript_urls() {
    let out = clean_edited_document_html(
        "<p onclick=\"x()\">Hi<script>alert(1)</script><a href=\"javascript:alert(1)\">go</a></p>",
    );
    assert!(!out.contains("script") && !out.contains("alert") && !out.contains("onclick"));
    assert!(!out.contains("javascript"));
    assert!(out.contains("Hi") && out.contains("go"));
}

#[test]
fn drops_style_and_unwraps_font_and_plain_spans() {
    let out = clean_edited_document_html(
        "<p style=\"color:red\"><font color=\"red\">a</font><span style=\"x\">b</span></p>",
    );
    assert_eq!(out, "<p>ab</p>");
}

#[test]
fn renames_b_i_and_div() {
    assert_eq!(
        clean_edited_document_html("<div><b>x</b> <i>y</i></div>"),
        "<p><strong>x</strong> <em>y</em></p>"
    );
}

#[test]
fn removes_empty_paragraphs() {
    let out = clean_edited_document_html("<p></p><p><br></p><p>&nbsp;</p><p>keep</p>");
    assert_eq!(out, "<p>keep</p>");
}

#[test]
fn unwraps_paragraph_around_a_list() {
    let out = clean_edited_document_html("<p><ul><li>one</li></ul></p>");
    assert_eq!(out, "<ul><li>one</li></ul>");
}

#[test]
fn links_open_in_a_new_tab_safely() {
    let out = clean_edited_document_html("<p><a href=\"https://example.org\">x</a></p>");
    assert!(out.contains("target=\"_blank\""));
    assert!(out.contains("rel=\"noopener noreferrer\""));
    assert!(out.contains("href=\"https://example.org\""));
}

#[test]
fn embed_links_survive_as_placeholder_spans() {
    let out = clean_edited_document_html(
        "<p>see <a href=\"embed:example.org-AbC\">the page</a> and [md](embed:other-XyZ)</p>",
    );
    assert!(out.contains("data-embed-ref=\"example.org-AbC\""));
    assert!(out.contains("data-display-text=\"the page\""));
    assert!(out.contains("data-embed-ref=\"other-XyZ\""));
    assert!(out.contains("embed-inline-placeholder"));
    assert!(!out.contains("href=\"embed:"));
}

#[test]
fn keeps_headings_lists_and_tables() {
    let html = "<h2>T</h2><ol><li>a</li></ol><table><thead><tr><th>h</th></tr></thead><tbody><tr><td colspan=\"2\">c</td></tr></tbody></table>";
    assert_eq!(clean_edited_document_html(html), html);
}

#[test]
fn clean_is_idempotent_and_empty_input_is_empty() {
    let once = clean_edited_document_html("<div><b>x</b><a href=\"https://example.org\">l</a></div>");
    assert_eq!(clean_edited_document_html(&once), once);
    assert_eq!(clean_edited_document_html(""), "");
}

#[test]
fn inline_image_data_uris_survive_and_other_data_urls_are_dropped() {
    let out = sanitize_document_html(
        "<p><img src=\"data:image/png;base64,AAAA\" alt=\"x\"><a href=\"data:text/html,hi\">l</a><img src=\"data:image/svg+xml,<svg>\"></p>",
    );
    assert!(out.contains("src=\"data:image/png;base64,AAAA\""), "{out}");
    assert!(!out.contains("data:text/html"), "{out}");
    assert!(!out.contains("data:image/svg"), "{out}");
}
