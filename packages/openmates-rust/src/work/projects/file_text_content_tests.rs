//! Project code-file text inside stored embed content: replayed history in
//! both forms and the restored head object.
use super::*;

const HEAD: &str = "type: code\nlanguage: javascript\nfilename: web-app/recipes.js\ncode: \"const recipes = [];\\n\"\nversion_number: 2\nstatus: finished\nline_count: 2";

#[test]
fn hosted_history_text_stays_text() {
    let text = version_text(Zeroizing::new("const recipes = [];\n".into()));
    assert_eq!(text.as_str(), "const recipes = [];\n");
}

#[test]
fn web_edit_snapshot_yields_its_code_text() {
    let text = version_text(Zeroizing::new(HEAD.into()));
    assert_eq!(text.as_str(), "const recipes = [];\n");
}

#[test]
fn project_code_snapshot_yields_only_the_source_text() {
    let project_head = HEAD.replacen("type: code", "type: code-code", 1);
    let text = version_text(Zeroizing::new(project_head));
    assert_eq!(text.as_str(), "const recipes = [];\n");
}

#[test]
fn json_source_file_is_not_mistaken_for_a_code_object() {
    let package = "{\"type\": \"module\", \"code\": \"x\"}";
    assert_eq!(
        version_text(Zeroizing::new(package.into())).as_str(),
        package
    );
}

#[test]
fn restored_head_keeps_fields_and_order_with_the_old_text() {
    let content = content_with_text(HEAD, "const recipes = [\"pancakes\"];\n", 3).expect("content");
    let fields = decode_content_fields(&content).expect("object");
    let keys: Vec<&str> = fields.iter().map(|(key, _)| key.as_str()).collect();
    assert_eq!(
        keys,
        [
            "type",
            "language",
            "filename",
            "code",
            "version_number",
            "status",
            "line_count"
        ]
    );
    let get = |name: &str| {
        fields
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, v)| v.clone())
    };
    assert_eq!(
        get("code"),
        Some(json!("const recipes = [\"pancakes\"];\n"))
    );
    assert_eq!(get("version_number"), Some(json!(3)));
    assert_eq!(get("line_count"), Some(json!(2)));
    assert_eq!(
        version_text(content).as_str(),
        "const recipes = [\"pancakes\"];\n"
    );
}

#[test]
fn legacy_content_field_is_replaced_in_place() {
    let legacy = "{\"type\":\"code\",\"content\":\"a\"}";
    let content = content_with_text(legacy, "b\nc", 2).expect("content");
    let fields = decode_content_fields(&content).expect("object");
    assert!(fields.iter().all(|(key, _)| key != "code"));
    assert_eq!(version_text(content).as_str(), "b\nc");
}

#[test]
fn refuses_a_head_that_is_not_an_object() {
    assert!(content_with_text("plain text", "x", 2).is_err());
}

#[test]
fn code_edit_content_replaces_code_fields_and_keeps_the_rest() {
    let text = code_edit_content(
        r#"{"type":"code","language":"rust","code":"old","line_count":1,"content_hash":"x","version_number":1}"#,
        "a\nb\n",
        2,
    )
    .expect("object head encodes");
    let value = crate::toon_decode::decode(&text)
        .expect("valid TOON")
        .to_json_value();
    assert_eq!(value["language"], "rust");
    assert_eq!(value["code"], "a\nb\n");
    assert_eq!(value["line_count"], 2);
    assert_eq!(value["version_number"], 2);
    assert_eq!(value["content_hash"], super::super::content_hash("a\nb\n"));
}

#[test]
fn code_edit_content_refuses_a_non_object_head() {
    assert!(code_edit_content("[1,2]", "x", 2).is_err());
}

const TABLE: &str = "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 |";

#[test]
fn cell_is_set_and_short_rows_are_padded() {
    let out = set_markdown_table_cell(TABLE, 0, 1, " x ").unwrap();
    assert_eq!(out, "| A | B |\n|---|---|\n| 1 | x |\n| 3 |");
    let padded = set_markdown_table_cell(TABLE, 1, 1, "y").unwrap();
    assert_eq!(padded, "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | y |");
}

#[test]
fn bad_cells_are_rejected() {
    assert!(set_markdown_table_cell(TABLE, 0, 0, "a|b").is_err());
    assert!(set_markdown_table_cell(TABLE, 0, 0, "a\nb").is_err());
    assert!(set_markdown_table_cell(TABLE, 2, 0, "a").is_err());
    assert!(set_markdown_table_cell(TABLE, 0, 2, "a").is_err());
}

#[test]
fn sheet_edit_mirrors_code_only_when_present() {
    let head = "type: sheet\ntable: \"| A |\\n|---|\\n| 1 |\"\nversion_number: 1";
    let out = sheet_cell_edit_content(head, 0, 0, "9", 2).unwrap();
    let fields = decode_content_fields(&out).unwrap();
    let get = |k: &str| fields.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
    assert_eq!(get("table"), Some(json!("| A |\n|---|\n| 9 |")));
    assert_eq!(get("code"), None);
    assert_eq!(get("version_number"), Some(json!(2)));
    let with_code = "type: sheet\ncode: \"| A |\\n|---|\\n| 1 |\"\nversion_number: 1";
    let out = sheet_cell_edit_content(with_code, 0, 0, "9", 2).unwrap();
    let fields = decode_content_fields(&out).unwrap();
    let find = |k: &str| fields.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
    assert_eq!(find("code"), Some(json!("| A |\n|---|\n| 9 |")));
    assert_eq!(find("table"), find("code"));
}

#[test]
fn doc_edit_drops_stale_fields_and_counts_words() {
    let head = "type: document\nhtml: \"<p>old</p>\"\npage_count: 3\npdf_s3_key: k\nversion_number: 1";
    let html = "<!-- t --><p>Hello &amp; <b>big</b> world</p>";
    let out = doc_edit_content(head, html, 2).unwrap();
    let fields = decode_content_fields(&out).unwrap();
    let find = |k: &str| fields.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
    assert_eq!(find("page_count"), None);
    assert_eq!(find("pdf_s3_key"), None);
    assert_eq!(find("html"), Some(json!(html)));
    assert_eq!(find("word_count"), Some(json!(4)));
    assert_eq!(find("version_number"), Some(json!(2)));
}

#[test]
fn deck_edit_content_sets_deck_facts_and_keeps_the_rest() {
    let markup = "<deck title=\"Plan\" aspect=\"16:9\" template=\"builtin:plain\">\n  <slide id=\"s1\">\n  </slide>\n</deck>\n";
    let head = r#"{"type":"slides","embed_ref":"deck-1","title":"Old","slide_count":9,"aspect":"4:3","version_number":1,"status":"processing"}"#;
    let text = deck_edit_content(head, markup, 2).expect("deck head encodes");
    let value = crate::toon_decode::decode(&text)
        .expect("valid TOON")
        .to_json_value();
    assert_eq!(value["embed_ref"], "deck-1");
    assert_eq!(value["type"], "slides");
    assert_eq!(value["slides_markup"], markup);
    assert_eq!(value["title"], "Plan");
    assert_eq!(value["slide_count"], 1);
    assert_eq!(value["aspect"], "16:9");
    assert_eq!(value["version_number"], 2);
    assert_eq!(value["status"], "finished");
}

#[test]
fn deck_edit_content_refuses_bad_head_and_markup() {
    assert!(deck_edit_content("[1]", "<deck>", 2).is_err());
    assert!(deck_edit_content("{}", "<deck><slide>", 2).is_err());
}
