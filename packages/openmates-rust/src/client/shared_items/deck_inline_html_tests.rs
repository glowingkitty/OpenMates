//! Tests of `deck_inline_markup_from_html` (mirrors the web `editableToMarkup` cases).

use super::deck::DeckDocument;
use super::deck_handles::DeckDocuments;
use super::deck_inline_html::deck_inline_markup_from_html as convert;

const DECK: &str = "<deck title=\"Plan\" aspect=\"16:9\" template=\"builtin:plain\">\n  <slide id=\"s1\">\n    <text id=\"e1\" x=\"80\" y=\"60\" w=\"1200\" h=\"120\">Hello</text>\n  </slide>\n</deck>\n";

#[test]
fn aliases_map_to_core_tags() {
    assert_eq!(convert("<strong>a</strong><em>b</em><ins>c</ins>"), "<b>a</b><i>b</i><u>c</u>");
    assert_eq!(convert("<b>a</b><i>b</i><u>c</u><s>d</s>"), "<b>a</b><i>b</i><u>c</u><s>d</s>");
    assert_eq!(convert("<strike>a</strike><del>b</del>"), "<s>a</s><s>b</s>");
}

#[test]
fn enter_lines_become_breaks_and_trailing_break_is_dropped() {
    assert_eq!(
        convert("First<div><strong>bold&nbsp;line</strong><span> &lt;x&gt;</span></div><br>"),
        "First<br/><b>bold line</b> &lt;x&gt;"
    );
    assert_eq!(convert("<div>one</div><div>two</div><p>three</p>"), "one<br/>two<br/>three");
    assert_eq!(convert("a<br><br>"), "a");
}

#[test]
fn lists_round_trip() {
    let markup = "Q3 <b>results</b> &amp; <i>more</i><br/><ul><li>one</li><li>two &lt;3</li></ul>";
    assert_eq!(convert("Q3 <b>results</b> &amp; <i>more</i><br><ul><li>one</li><li>two &lt;3</li></ul>"), markup);
    assert_eq!(convert("<ol><li>a<ul><li>b</li></ul></li></ol>"), "<ol><li>a<ul><li>b</li></ul></li></ol>");
}

#[test]
fn escapes_and_strips() {
    assert_eq!(convert("a &lt; b &amp; c &gt; d"), "a &lt; b &amp; c &gt; d");
    assert_eq!(convert("x<script>alert(1)</script><style>p{}</style>y"), "xy");
    assert_eq!(convert("<b onclick=\"x()\" style=\"color:red\">k</b>"), "<b>k</b>");
    assert_eq!(convert("<a href=\"x\">link</a> <font>f</font>"), "link f");
    assert_eq!(convert("  \u{a0}hi  "), "hi");
}

#[test]
fn result_is_accepted_by_set_text_content() {
    let markup = convert("Q3 <strong>results</strong> &amp; <div>two &lt;3<br></div><ul><li>a</li></ul><br>");
    let mut decks = DeckDocuments::new();
    let opened: serde_json::Value = serde_json::from_str(&decks.open(DECK).expect("opens")).expect("json");
    let handle = u32::try_from(opened["handle"].as_u64().expect("handle")).expect("u32");
    let op = serde_json::json!({"op":"set_text_content","slide_id":"s1","element_id":"e1","markup":markup});
    let applied: serde_json::Value =
        serde_json::from_str(&decks.apply(handle, &op.to_string()).expect("applies")).expect("json");
    assert_eq!(applied["outcome"]["outcome"], "applied");
    let _ = DeckDocument::from_markup(&decks.to_markup(handle).expect("markup"), 1).expect("normalised");
}
