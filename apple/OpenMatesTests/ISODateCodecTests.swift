// Shared ISO 8601 parsing used by views and renderers. Build 102 hang reports
// showed view bodies constructing ISO8601DateFormatter on every re-render; the
// shared codec must parse both wire shapes and stay cheap on repeat calls.

import XCTest
@testable import OpenMates

final class ISODateCodecTests: XCTestCase {
    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testParsesPlainAndFractionalTimestamps() {
        XCTAssertEqual(ISODate.parse("2026-12-05T10:44:00Z")?.timeIntervalSince1970, 1_796_467_440)
        XCTAssertEqual(ISODate.parse("2026-12-05T10:44:00.250Z")?.timeIntervalSince1970 ?? 0, 1_796_467_440.25, accuracy: 0.001)
        XCTAssertEqual(ISODate.parse("2026-12-05T11:44:00+01:00")?.timeIntervalSince1970, 1_796_467_440)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testRejectsEmptyAndInvalidValues() {
        XCTAssertNil(ISODate.parse(""))
        XCTAssertNil(ISODate.parse("today"))
        XCTAssertNil(ISODate.parse("2026-13-45"))
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testFormatsWithoutFractionalSeconds() {
        XCTAssertEqual(ISODate.string(from: Date(timeIntervalSince1970: 1_796_467_440)), "2026-12-05T10:44:00Z")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testRepeatedParsingStaysCheapForRenderPaths() {
        let values = (0..<200).map { String(format: "2026-12-05T10:%02d:%02dZ", $0 / 60, $0 % 60) }
        let start = Date()
        for _ in 0..<50 { for value in values { _ = ISODate.parse(value) } }
        XCTAssertLessThan(Date().timeIntervalSince(start), 1.0, "10k cached parses must not rebuild ICU formatters")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testCivilDateCodecIsStrictAndRepeatsResults() {
        let first = CivilDateCodec.utc.parse("2026-12-05T10:30:00", format: "yyyy-MM-dd'T'HH:mm:ss")
        XCTAssertEqual(first, Date(timeIntervalSince1970: 1_796_466_600))
        XCTAssertEqual(CivilDateCodec.utc.parse("2026-12-05T10:30:00", format: "yyyy-MM-dd'T'HH:mm:ss"), first)
        XCTAssertNil(CivilDateCodec.utc.parse("2026-02-30T10:30:00", format: "yyyy-MM-dd'T'HH:mm:ss"), "Strict parsing rejects impossible dates")
        XCTAssertEqual(CivilDateCodec.utc.string(from: Date(timeIntervalSince1970: 1_796_466_600), format: "yyyy-MM-dd'T'HH:mm:ss"),
                       "2026-12-05T10:30:00")
        XCTAssertNotNil(UpcomingMemoryActivityPolicy.parseTimestamp("2026-12-05T10:30:00Z"))
        XCTAssertNil(UpcomingMemoryActivityPolicy.parseTimestamp("2026-12-05T10:30:00"), "A timestamp without an offset is refused")
    }
}
