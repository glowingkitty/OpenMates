// Specification: specifications/features/pii-protection/specification.yml
// Assertions: pii.composer.detect-redact-exclude
// Unit coverage for the privacy protection rules: names, addresses, never-flag words and settings decoding.

import XCTest
@testable import OpenMates

final class PrivacyProtectionDetectionTests: XCTestCase {
    private func match(_ type: PIIType, _ value: String) -> PIIMatch {
        PIIMatch(id: "m-\(value)", type: type, value: value, range: NSRange(location: 0, length: value.count),
                 placeholder: PIIDetector.placeholder(for: type, count: 1, value: value))
    }

    // contract-test: supporting surface=gui.apple assertions=pii.composer.detect-redact-exclude

    func testNamesUseTheNamesCategoryNotSecrets() {
        XCTAssertEqual(PrivacyFilterModelLabel.privatePerson.categoryKeys, ["names"])
        XCTAssertEqual(PrivacyFilterModelLabel.privatePerson.piiType, .name)
        XCTAssertTrue(PIIDetector.placeholder(for: .name, count: 1, value: "Jana Wolff").hasPrefix("[NAME_1_"))
    }

    // contract-test: supporting surface=gui.apple assertions=pii.composer.city-not-personal

    func testAddressNeedsStreetAndHouseNumber() {
        XCTAssertTrue(PIIDetector.looksLikeStreetAddress("Kastanienallee 41"))
        XCTAssertTrue(PIIDetector.looksLikeStreetAddress("221 Baker Street"))
        XCTAssertFalse(PIIDetector.looksLikeStreetAddress("Brandenburger Tor"))
        XCTAssertFalse(PIIDetector.looksLikeStreetAddress("Berlin"))
        XCTAssertFalse(PIIDetector.looksLikeStreetAddress("10115 Berlin"))
    }

    // contract-test: supporting surface=gui.apple assertions=pii.composer.city-not-personal,pii.composer.category-choices

    func testLoneCityIsOnlyFlaggedWhenCitiesIsOn() {
        XCTAssertTrue(PIIPrivacySettings.enabled.disabledCategories.isSuperset(of: ["cities", "organisations"]))
        XCTAssertEqual(PrivacyFilterModelLabel.placeName.categoryKeys, ["cities"])
        XCTAssertEqual(PrivacyFilterModelLabel.placeName.piiType, .city)
    }

    // contract-test: supporting surface=gui.apple assertions=pii.composer.highlight-choices

    func testNeverFlagWordsAreNeverFlaggedExceptMandatorySecrets() {
        let matches = [match(.name, "Kubernetes"), match(.name, "Jana Wolff"), match(.genericSecret, "kubernetes")]
        let kept = PIIDetector.applyNeverFlag(matches, neverFlag: ["kubernetes"])
        XCTAssertEqual(kept.map(\.value), ["Jana Wolff", "kubernetes"])
    }

    // contract-test: supporting surface=gui.apple assertions=pii.composer.category-choices,pii.composer.highlight-choices

    func testDetectHonoursNeverFlagForEmail() {
        let text = "Write to ops@example.org please"
        XCTAssertEqual(PIIDetector.detect(in: text).count, 1)
        XCTAssertTrue(PIIDetector.detect(in: text, options: PIIDetectionOptions(neverFlag: ["ops@example.org"])).isEmpty)
    }

    // contract-test: supporting surface=gui.apple assertions=pii.composer.category-choices,pii.composer.highlight-choices

    func testOldSettingsJSONGetsNewDefaults() throws {
        let json = Data(#"{"masterEnabled":true,"categories":{"phone_numbers":false}}"#.utf8)
        let settings = try ApplePIIDetectionSettings.decode(fromJSON: json)
        XCTAssertEqual(settings.categories["cities"], false)
        XCTAssertEqual(settings.categories["organisations"], false)
        XCTAssertEqual(settings.categories["names"], true)
        XCTAssertEqual(settings.categories["phone_numbers"], false)
        XCTAssertTrue(settings.neverFlag.isEmpty)
    }

    // contract-test: supporting surface=gui.apple assertions=pii.composer.category-choices,pii.composer.highlight-choices

    func testNeverFlagJSONRoundTripAppliesOnlyActiveWords() throws {
        let json = Data(#"{"masterEnabled":true,"categories":{},"neverFlag":[{"word":"Kubernetes","enabled":true},{"word":" Berlin ","enabled":false}]}"#.utf8)
        let settings = try ApplePIIDetectionSettings.decode(fromJSON: json)
        XCTAssertEqual(settings.neverFlag.count, 2)
        XCTAssertEqual(settings.activeNeverFlagWords, ["kubernetes"])
        let detector = ApplePrivacySettingsState(detectionSettings: settings).detectorSettings
        XCTAssertEqual(detector.detectionOptions.neverFlag, ["kubernetes"])
    }
}
