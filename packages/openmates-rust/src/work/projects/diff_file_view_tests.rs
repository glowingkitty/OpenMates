//! File view of a Project edit: hunk numbering, streaming, preview window and
//! the full file with the changes in place (projects.agentic.files-as-code-embeds).

use super::diff_file_view::*;

const PATCH: &str = "--- a/index.html\n+++ b/index.html\n@@ -16,5 +16,6 @@\n <ul id=\"habits\"></ul>\n <form>\n-  <button>Add</button>\n+  <button>Add habit</button>\n+  <a href=\"overview.html\">Weekly overview</a>\n </form>\n <script src=\"src/app.js\"></script>\n";

fn kinds(lines: &[DiffFileLine]) -> Vec<DiffLineKind> {
    lines.iter().map(|l| l.kind).collect()
}

#[test]
fn numbers_context_and_added_lines_in_the_new_file_and_removed_lines_in_the_old() {
    let lines = diff_file_lines(PATCH);
    assert_eq!(lines.len(), 7);
    assert_eq!((lines[0].old_line, lines[0].new_line), (Some(16), Some(16)));
    assert_eq!(lines[2].kind, DiffLineKind::Removed);
    assert_eq!((lines[2].old_line, lines[2].new_line), (Some(18), None));
    assert_eq!(lines[3].kind, DiffLineKind::Added);
    assert_eq!((lines[3].old_line, lines[3].new_line), (None, Some(18)));
    assert_eq!(lines[4].new_line, Some(19));
    assert_eq!((lines[5].old_line, lines[5].new_line), (Some(19), Some(20)));
    assert_eq!(lines[3].text, "  <button>Add habit</button>");
    assert!(lines.iter().all(|l| !l.text.starts_with("@@")));
}

#[test]
fn a_streaming_patch_shows_the_lines_received_so_far() {
    let partial = "--- a/index.html\n+++ b/index.html\n@@ -16,5 +16,6 @@\n <ul id=\"habits\"></ul>\n <form>\n-  <butt";
    let lines = diff_file_lines(partial);
    assert_eq!(
        kinds(&lines),
        vec![
            DiffLineKind::Context,
            DiffLineKind::Context,
            DiffLineKind::Removed
        ]
    );
    assert_eq!(lines[2].text, "  <butt");
    assert!(diff_file_lines("--- a/x\n+++ b/x\n@@ -1").is_empty());
}

#[test]
fn separate_hunks_are_joined_by_a_gap() {
    let patch = "@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -40,2 +40,3 @@\n y\n+z2\n z\n";
    let lines = diff_file_lines(patch);
    assert_eq!(lines[3].kind, DiffLineKind::Gap);
    assert_eq!(lines[4].new_line, Some(40));
    assert_eq!(lines[5].new_line, Some(41));
}

#[test]
fn the_preview_window_is_the_first_change_with_context_inside_its_hunk() {
    let lines = diff_file_lines(PATCH);
    let window = diff_preview_window(&lines);
    // Block of 3 changed lines (removed + 2 added): 2 context lines each side.
    assert_eq!(window.first().and_then(|l| l.new_line), Some(16));
    assert_eq!(window.last().and_then(|l| l.new_line), Some(21));
    let patch = "@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -40,2 +40,3 @@\n y\n+z2\n z\n";
    let window = diff_preview_window(&diff_file_lines(patch));
    assert!(window.iter().all(|l| l.kind != DiffLineKind::Gap));
    assert_eq!(window.first().and_then(|l| l.new_line), Some(1));
}

#[test]
fn the_full_file_shows_every_line_with_the_changes_in_place() {
    let mut file: Vec<String> = (1..=15).map(|n| format!("line {n}")).collect();
    file.extend(
        [
            "<ul id=\"habits\"></ul>",
            "<form>",
            "  <button>Add habit</button>",
            "  <a href=\"overview.html\">Weekly overview</a>",
            "</form>",
            "<script src=\"src/app.js\"></script>",
            "</body>",
        ]
        .map(String::from),
    );
    let full = full_file_with_changes(&file.join("\n"), PATCH).expect("patch matches the file");
    assert_eq!(full.len(), file.len() + 1);
    assert_eq!(full[0].kind, DiffLineKind::Context);
    assert_eq!((full[0].old_line, full[0].new_line), (Some(1), Some(1)));
    assert_eq!(full[17].kind, DiffLineKind::Removed);
    assert_eq!(full[18].kind, DiffLineKind::Added);
    assert_eq!(full[19].kind, DiffLineKind::Added);
    // After one removed and two added lines, old numbers trail by one.
    assert_eq!((full[20].old_line, full[20].new_line), (Some(19), Some(20)));
    assert_eq!((full[22].old_line, full[22].new_line), (Some(21), Some(22)));
}

#[test]
fn a_patch_that_does_not_match_the_file_falls_back() {
    assert!(full_file_with_changes("something else\n", PATCH).is_none());
}

#[test]
fn a_hunk_that_starts_with_removed_lines_keeps_them_at_their_own_place() {
    let file = "a\nb\nc\nd\ne\nf\n";
    // Second hunk starts with a removed line (no context before it): old line 5
    // "x" was removed right before new line 5 "e".
    let patch = "@@ -1,2 +1,2 @@\n-A\n+a\n b\n@@ -5,2 +5,1 @@\n-x\n e\n";
    let full = full_file_with_changes(file, patch).expect("patch matches the file");
    let removed_x = full
        .iter()
        .position(|l| l.text == "x")
        .expect("removed line shown");
    assert_eq!(full[removed_x + 1].text, "e");
    assert_eq!(full[removed_x].kind, DiffLineKind::Removed);
    // A pure deletion "+3,0" sits after new line 3.
    let deletion = "@@ -4,1 +3,0 @@\n-gone\n";
    let full = full_file_with_changes(file, deletion).expect("deletion matches");
    let gone = full
        .iter()
        .position(|l| l.text == "gone")
        .expect("removed line shown");
    assert_eq!(full[gone - 1].text, "c");
}
