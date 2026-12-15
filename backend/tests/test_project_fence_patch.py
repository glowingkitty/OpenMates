"""Model-written diff fences become exact unified diffs without changing what they edit."""

from backend.apps.ai.processing.project_fence_patch import canonical_fence_patch


# contract-test: tooling
def test_miscounted_hunk_without_headers_gets_exact_counts_and_headers():
    patch = "@@ -3,9 +3,2 @@\n <ul>\n+  <li><a href=\"overview.html\">Overview</a></li>\n </ul>\n"
    assert canonical_fence_patch("index.html", patch) == (
        "--- a/index.html\n+++ b/index.html\n@@ -3,2 +3,3 @@\n <ul>\n"
        "+  <li><a href=\"overview.html\">Overview</a></li>\n </ul>\n"
    )


# contract-test: tooling
def test_later_hunks_get_new_starts_shifted_by_earlier_hunks():
    patch = "--- README.md\n+++ README.md\n@@ -1,1 +1,1 @@\n # Habits\n+\n+A tracker.\n@@ -10 +10 @@\n-old\n+new\n"
    assert canonical_fence_patch("README.md", patch).splitlines()[2:] == [
        "@@ -1,1 +1,3 @@", " # Habits", "+", "+A tracker.",
        "@@ -10,1 +12,1 @@", "-old", "+new",
    ]


# contract-test: tooling
def test_empty_context_line_without_its_space_is_kept_as_context():
    patch = "@@ -1,3 +1,4 @@\n a\n\n+b\n c\n"
    assert canonical_fence_patch("x.txt", patch).splitlines()[2:] == [
        "@@ -1,3 +1,4 @@", " a", " ", "+b", " c",
    ]


# contract-test: tooling
def test_pure_insertion_and_pure_deletion_coordinates():
    assert canonical_fence_patch("x", "@@ -0,0 +1 @@\n+first\n").splitlines()[2] == "@@ -0,0 +1,1 @@"
    assert canonical_fence_patch("x", "@@ -2 +2 @@\n-gone\n").splitlines()[2] == "@@ -2,1 +1,0 @@"


# contract-test: tooling
def test_rows_without_a_prefix_or_prose_are_left_to_the_applier():
    unprefixed = "@@ -1 +1 @@\n-a\nb\n"
    prose = "Change the title:\n@@ -1 +1 @@\n-a\n+b\n"
    assert canonical_fence_patch("x", unprefixed) == unprefixed
    assert canonical_fence_patch("x", prose) == prose
    assert canonical_fence_patch("x", "no hunks") == "no hunks"


# contract-test: tooling
def test_an_exact_diff_is_passed_on_byte_for_byte():
    patch = "--- a/app/index.html\n+++ b/app/index.html\n@@ -1 +1 @@\n-<h1>New</h1>\n+<h1>Changed</h1>\n"
    assert canonical_fence_patch("app/index.html", patch) is patch
