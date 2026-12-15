// Unit coverage for unified-diff line classification used by code embeds.
// Synthetic diffs only; no account, network or Project files.

import XCTest
@testable import OpenMates

final class CodeDiffLinesTests: XCTestCase {
    private let diff = [
        "--- a/src/app.ts", "+++ b/src/app.ts", "@@ -1,3 +1,3 @@",
        " keep", "-old", "+new", "\\ No newline at end of file"
    ].joined(separator: "\n")

    private func kinds(_ code: String, streaming: Bool = false) -> [CodeDiffLineKind] {
        CodeDiffLines.parse(code, isStreaming: streaming).map(\.kind)
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testClassifiesHeadersHunkContextAddedRemovedAndNoNewlineMarker() {
        XCTAssertEqual(kinds(diff), [.fileHeader, .fileHeader, .hunk, .context, .removed, .added, .noNewline])
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testLinesKeepTheirRawMarkerText() {
        let lines = CodeDiffLines.parse(diff, isStreaming: false)
        XCTAssertEqual(lines[4].text, "-old")
        XCTAssertEqual(lines[5].text, "+new")
        XCTAssertEqual(lines.map(\.id), Array(0..<7))
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testDashesInsideAHunkAreRemovedLinesNotFileHeaders() {
        let code = "@@ -1,2 +1,1 @@\n--- not a header\n keep\n"
        XCTAssertEqual(kinds(code), [.hunk, .removed, .context])
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testPartialLastLineRendersAsContextWhileStreamingOnly() {
        let code = "@@ -1,1 +1,2 @@\n keep\n+par"
        XCTAssertEqual(kinds(code, streaming: true), [.hunk, .context, .context])
        XCTAssertEqual(kinds(code, streaming: false), [.hunk, .context, .added])
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testTrailingNewlineAddsNoEmptyLineAndBlankHunkLineIsContext() {
        XCTAssertEqual(kinds("@@ -1,2 +1,2 @@\n\n-x\n+y\n"), [.hunk, .context, .removed, .added])
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testIncrementalCacheMatchesOneShotParseForGrowingDiff() {
        let cache = CodeDiffLineCache()
        var seen = ""
        for character in diff {
            seen.append(character)
            XCTAssertEqual(cache.lines(for: seen, isStreaming: true), CodeDiffLines.parse(seen, isStreaming: true))
        }
        XCTAssertEqual(cache.lines(for: diff, isStreaming: false), CodeDiffLines.parse(diff, isStreaming: false))
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testHunkCountsDefaultMissingCountToOne() {
        XCTAssertEqual(CodeDiffLines.hunkCounts("@@ -4 +4,0 @@"), CodeDiffParseState(remainingOld: 1, remainingNew: 0))
        XCTAssertTrue(CodeDiffLines.isDiffLanguage(" Diff "))
        XCTAssertFalse(CodeDiffLines.isDiffLanguage("swift"))
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.files-as-code-embeds
    func testFullscreenCentresOnTheMiddleOfTheFirstChangedBlock() {
        let lines = CodeDiffLines.parse("@@ -1,5 +1,5 @@\n a\n b\n-c\n+C\n+D\n e\n-f\n", isStreaming: false)
        // Rows: hunk 0, a 1, b 2, -c 3, +C 4, +D 5, e 6, -f 7: first block 3...5.
        XCTAssertEqual(CodeDiffLines.firstChangeBlockCenter(lines), 4)
        XCTAssertNil(CodeDiffLines.firstChangeBlockCenter(CodeDiffLines.parse("@@ -1,1 +1,1 @@\n a\n", isStreaming: false)))
    }
}
