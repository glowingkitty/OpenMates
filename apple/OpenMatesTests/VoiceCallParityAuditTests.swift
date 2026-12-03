// Apple voice call parity audit: microphone permission refusal and call-turn speech admission.
// Web source: frontend/packages/ui/src/services/voiceCall.ts (`microphone_denied`).
// Specification: specifications/features/video-call/specification.yml
// Deterministic evidence only: no real microphone prompt, speaker or Bluetooth route is exercised.
import XCTest
@testable import OpenMates

@MainActor
final class VoiceCallParityAuditTests: XCTestCase {
    // contract-test: supporting surface=gui.apple assertions=video-call.privacy.first-call-warning
    func testNativeConsentUsesTheCurrentServerDisclosureVersion() throws {
        let submitted = try JSONEncoder().encode(NativeVoiceCallConsentAcknowledgment.Submission())
        XCTAssertEqual(try JSONSerialization.jsonObject(with: submitted) as? [String: Int], ["version": 3])
        let pending = Data(#"{"version":3,"acknowledged":false,"acknowledged_at":null}"#.utf8)
        let accepted = Data(#"{"version":3,"acknowledged":true,"acknowledged_at":1700000000}"#.utf8)
        XCTAssertFalse(try NativeVoiceCallConsentAcknowledgment.read(pending).acknowledged)
        XCTAssertTrue(try NativeVoiceCallConsentAcknowledgment.read(accepted).acknowledged)
        for invalid in [
            #"{"version":2,"acknowledged":true,"acknowledged_at":1700000000}"#,
            #"{"version":3,"acknowledged":true,"acknowledged_at":null}"#,
            #"{"version":3,"acknowledged":false,"acknowledged_at":1700000000}"#
        ] {
            XCTAssertThrowsError(try NativeVoiceCallConsentAcknowledgment.read(Data(invalid.utf8))) {
                XCTAssertEqual($0 as? NativeVoiceCallError, .consentUnavailable)
            }
        }
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.single-owner
    func testRefusedMicrophonePermissionHasItsOwnLocalizedError() {
        XCTAssertEqual(AppStrings.nativeCallError(.microphoneDenied), AppStrings.nativeCall("microphone_denied"))
        XCTAssertNotEqual(AppStrings.nativeCallError(.microphoneDenied), AppStrings.nativeCallError(.audioUnavailable))
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.complete-turn-admission
    func testSpeechAdmissionFollowsCallIdentityNotTurnIdentity() {
        // A resumed turn (after a Memory approval) is tagged with the same call id and is admitted.
        XCTAssertTrue(NativeVoiceCallSpeechAdmission.permits(taggedCallID: "call-1", activeCallID: "call-1"))
        XCTAssertFalse(NativeVoiceCallSpeechAdmission.permits(taggedCallID: "call-1", activeCallID: "call-2"))
        XCTAssertFalse(NativeVoiceCallSpeechAdmission.permits(taggedCallID: "call-1", activeCallID: nil))
        XCTAssertTrue(NativeVoiceCallSpeechAdmission.permits(taggedCallID: nil, activeCallID: "call-1"))
    }
}
