//! Assistant update diffs with wrong hunk headers are located by their exact old lines, repaired and stored as exact diffs.
use super::*;

const TEST: &str = "import { test } from '@playwright/test';\n\ntest('adds', async ({ page }) => {\n  await page.goto('/');\n  await expect(page.getByRole('heading', { name: 'Pancakes' })).toBeVisible();\n});\n";
const PATH: &str = "web-app/tests/recipe.spec.js";

fn diff(body: &str) -> String {
    format!("--- a/{PATH}\n+++ b/{PATH}\n{body}")
}

#[test]
fn wrong_hunk_counts_and_start_are_repaired_and_stored_exactly() {
    // Off-by-two start and a count that ignores the blank context line.
    let model = diff(
        "@@ -3,2 +3,2 @@\n   await page.goto('/');\n-  await expect(page.getByRole('heading', { name: 'Pancakes' })).toBeVisible();\n+  await expect(page.getByRole('heading', { name: 'Pancakes', level: 2 })).toBeVisible();\n });\n",
    );
    let expected = TEST.replace("'Pancakes' })", "'Pancakes', level: 2 })");
    assert_eq!(
        apply_exact_patch(TEST, &model, PATH),
        Err(HostedFileError::Refused("invalid_patch"))
    );
    let (next, stored) = apply_update_patch(TEST, &model, PATH).unwrap();
    assert_eq!(next, expected);
    assert!(stored.contains("@@ -4,3 +4,3 @@\n"), "{stored}");
    assert_eq!(apply_exact_patch(TEST, &stored, PATH).unwrap(), expected);
}

#[test]
fn blank_context_line_without_space_is_accepted() {
    let model = diff(
        "@@ -1,3 +1,3 @@\n-import { test } from '@playwright/test';\n+import { test, expect } from '@playwright/test';\n\n test('adds', async ({ page }) => {\n",
    );
    let (next, _) = apply_update_patch(TEST, &model, PATH).unwrap();
    assert!(next.starts_with("import { test, expect } from '@playwright/test';\n\ntest('adds'"));
}

#[test]
fn exact_diffs_are_stored_unchanged() {
    let exact =
        diff("@@ -4,1 +4,1 @@\n-  await page.goto('/');\n+  await page.goto('/recipes');\n");
    let (_, stored) = apply_update_patch(TEST, &exact, PATH).unwrap();
    assert_eq!(stored, exact);
}

#[test]
fn unlocatable_or_ambiguous_hunks_stay_refused() {
    let refused = Err(HostedFileError::Refused("invalid_patch"));
    // Old line not in the file.
    let missing = diff("@@ -1,1 +1,1 @@\n-const nope = 1;\n+const yes = 1;\n");
    assert_eq!(apply_update_patch(TEST, &missing, PATH), refused);
    // The same line twice, stated start equally far from both.
    let twice = "a\nx\nb\nx\nc\n";
    let ambiguous = diff("@@ -3,1 +3,1 @@\n-x\n+y\n");
    assert_eq!(apply_update_patch(twice, &ambiguous, PATH), refused);
    // A pure insertion has no anchor to check.
    let insertion = diff("@@ -9,0 +9,1 @@\n+// added\n");
    assert_eq!(apply_update_patch(TEST, &insertion, PATH), refused);
    // A final line without newline needs the exact marker.
    let unterminated = diff("@@ -2,1 +2,1 @@\n-b\n+c\n");
    assert_eq!(apply_update_patch("a\nb", &unterminated, PATH), refused);
    // Another file's headers are never repaired into this one.
    let other = "--- a/other.js\n+++ b/other.js\n@@ -9,1 +9,1 @@\n-  await page.goto('/');\n+  await page.goto('/x');\n";
    assert_eq!(apply_update_patch(TEST, other, PATH), refused);
}

#[test]
fn a_pure_deletion_hunk_is_repaired_with_its_zero_count_start() {
    // Removing a whole block (new count 0) after another hunk: the model's
    // starts are wrong; the repaired diff must still apply exactly.
    let file = "<a>\n  <b/>\n  <i>Test</i>\n</a>\n\n.x {\n  c: 1;\n}\n.t {\n  p: 2;\n}\n\n";
    let model = "--- f.svelte\n+++ f.svelte\n@@ -9,3 +9,2 @@\n   <b/>\n-  <i>Test</i>\n </a>\n@@ -40,4 +39,0 @@\n-.t {\n-  p: 2;\n-}\n-\n";
    let (next, stored) = apply_update_patch(file, model, "f.svelte").unwrap();
    assert_eq!(next, "<a>\n  <b/>\n</a>\n\n.x {\n  c: 1;\n}\n");
    assert_eq!(apply_exact_patch(file, &stored, "f.svelte").unwrap(), next);
    assert!(stored.contains("@@ -9,4 +7,0 @@"), "{stored}");
}

const STYLED: &str = "<div>\n    <Footer\n        x\n    />\n</div>\n\n<style>\n    .a {\n        display: none;\n    }\n\n\n</style>\n";

#[test]
fn context_that_leaves_out_blank_lines_is_repaired_keeping_them() {
    // Self-modify proof run 21: the model wrote `}` directly followed by
    // `</style>`, but the file has two blank lines between them.
    let model = "--- f.svelte\n+++ f.svelte\n@@ -2,4 +2,5 @@\n     <Footer\n         x\n     />\n+    <p>Test message</p>\n </div>\n@@ -40,3 +41,6 @@\n     .a {\n         display: none;\n     }\n+\n+    .t {\n+    }\n </style>\n";
    let (next, stored) = apply_update_patch(STYLED, model, "f.svelte").unwrap();
    assert_eq!(
        next,
        "<div>\n    <Footer\n        x\n    />\n    <p>Test message</p>\n</div>\n\n<style>\n    .a {\n        display: none;\n    }\n\n    .t {\n    }\n\n\n</style>\n"
    );
    assert_eq!(
        apply_exact_patch(STYLED, &stored, "f.svelte").unwrap(),
        next
    );
}

#[test]
fn blank_tolerance_never_excuses_a_changed_non_blank_line() {
    let refused = Err(HostedFileError::Refused("invalid_patch"));
    let wrong = "--- f.svelte\n+++ f.svelte\n@@ -8,3 +8,4 @@\n     .a {\n         display: block;\n     }\n+    .t {}\n </style>\n";
    assert_eq!(apply_update_patch(STYLED, wrong, "f.svelte"), refused);
    // Removing a blank line that is not there stays refused too.
    let missing_blank = "--- f.svelte\n+++ f.svelte\n@@ -3,2 +3,1 @@\n         x\n-\n     />\n";
    assert_eq!(
        apply_update_patch(STYLED, missing_blank, "f.svelte"),
        refused
    );
}

const PKG: &str = "{\n  \"name\": \"app\",\n  \"scripts\": {\n    \"dev\": \"vite\",\n    \"build\": \"vite build\"\n  }\n}\n";

#[test]
fn a_diff_without_file_headers_is_applied_to_the_fence_target() {
    // The fence names the file, so models often send only `@@` hunks.
    let model = "@@ -4,2 +4,3 @@\n     \"dev\": \"vite\",\n+    \"test\": \"vitest\",\n     \"build\": \"vite build\"\n";
    let (next, stored) = apply_update_patch(PKG, model, "package.json").unwrap();
    assert!(next.contains("\"test\": \"vitest\",\n    \"build\""), "{next}");
    assert_eq!(apply_exact_patch(PKG, &stored, "package.json").unwrap(), next);
    // Bare `@@` markers without numbers work too.
    let bare = "@@\n     \"dev\": \"vite\",\n+    \"test\": \"vitest\",\n     \"build\": \"vite build\"\n";
    assert_eq!(apply_update_patch(PKG, bare, "package.json").unwrap().0, next);
}

#[test]
fn trailing_whitespace_and_crlf_drift_in_the_diff_is_tolerated() {
    let model = "--- a/package.json\r\n+++ b/package.json\r\n@@ -4,2 +4,3 @@\r\n     \"dev\": \"vite\",  \r\n+    \"test\": \"vitest\",\r\n     \"build\": \"vite build\"\r\n";
    let (next, stored) = apply_update_patch(PKG, model, "package.json").unwrap();
    assert!(next.contains("\"dev\": \"vite\",\n    \"test\": \"vitest\",\n"), "{next}");
    assert!(!next.contains('\r'));
    assert_eq!(apply_exact_patch(PKG, &stored, "package.json").unwrap(), next);
}

#[test]
fn indentation_drift_in_context_is_matched_whitespace_insensitively() {
    let model = "--- a/package.json\n+++ b/package.json\n@@ -4,2 +4,3 @@\n \"dev\": \"vite\",\n+    \"test\": \"vitest\",\n   \"build\": \"vite build\"\n";
    let (next, _) = apply_update_patch(PKG, model, "package.json").unwrap();
    assert!(next.contains("    \"dev\": \"vite\",\n    \"test\": \"vitest\",\n    \"build\""), "{next}");
}

#[test]
fn an_ambiguous_whitespace_match_is_still_refused() {
    let file = "a\n  x\nb\nc\nx\nd\n";
    let model = "--- f.txt\n+++ f.txt\n@@ -1,1 +1,2 @@\n-x\n+y\n";
    // Both `  x` and `x` match ignoring whitespace; the stated start 1 is
    // equally far from neither exactly, so only the exact one may win.
    let (next, _) = apply_update_patch(file, model, "f.txt").unwrap();
    assert_eq!(next, "a\n  x\nb\nc\ny\nd\n");
}
