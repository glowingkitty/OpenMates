// Unit tests for on-device speech to text in the web interface (TASK-753): the pinned Voz
// model files, the Wi-Fi-only download policy, the bridge's status values and its
// vocabulary limits. Live transcription on the Neural Engine is proven on the owner's iPhone.

import XCTest
@testable import OpenMates

@MainActor
final class OnDeviceSpeechTests: XCTestCase {
    // contract-test: direct surface=gui.apple assertions=apple-on-device-speech.model-download
    func testPinnedModelFilesPassTheOfflineCatalogRules() throws {
        #if os(iOS)
        XCTAssertEqual(VozModelFiles.files.count, 18)
        XCTAssertEqual(VozModelFiles.totalBytes, 336_665_673)
        // The same validation the offline-model catalog applies: Hugging Face host, a pinned
        // 40-hex revision, lowercase SHA-256, safe relative paths, sizes that add up.
        let manifest = LocalModelManifest(id: .whisper, revision: VozModelFiles.revision,
                                          estimatedSizeBytes: VozModelFiles.totalBytes, files: VozModelFiles.files)
        XCTAssertNoThrow(try LocalModelCatalog(models: [manifest]).validated())
        XCTAssertTrue(VozModelFiles.files.allSatisfy { $0.url.absoluteString.hasPrefix(VozModelFiles.urlPrefix) })
        #endif
    }

    // contract-test: direct surface=gui.apple assertions=apple-on-device-speech.model-download
    func testModelRequestsStayOffMobileDataUntilAllowed() throws {
        #if os(iOS)
        let url = try XCTUnwrap(VozModelFiles.files.first?.url)
        let other = try XCTUnwrap(URL(string: "https://huggingface.co/example/model/resolve/abc/file.bin"))
        LocalModelNetworkPolicy.setAllowsExpensive(false, forURLPrefix: VozModelFiles.urlPrefix)
        XCTAssertFalse(LocalModelNetworkPolicy.request(for: url).allowsExpensiveNetworkAccess)
        XCTAssertFalse(LocalModelNetworkPolicy.request(for: url).allowsConstrainedNetworkAccess)
        XCTAssertTrue(LocalModelNetworkPolicy.request(for: other).allowsExpensiveNetworkAccess)
        LocalModelNetworkPolicy.setAllowsExpensive(true, forURLPrefix: VozModelFiles.urlPrefix)
        XCTAssertTrue(LocalModelNetworkPolicy.request(for: url).allowsExpensiveNetworkAccess)
        #endif
    }

    // contract-test: direct surface=gui.apple assertions=apple-on-device-speech.cloud-fallback
    func testStatusValuesMatchTheWebContractAndLanguagesFallBack() {
        #if os(iOS)
        XCTAssertEqual(VozModelState.ready.bridgeValue["state"] as? String, "ready")
        XCTAssertEqual(VozModelState.waitingForWiFi.bridgeValue["state"] as? String, "waiting_for_wifi")
        XCTAssertEqual(VozModelState.waitingForWiFi.bridgeValue["bytes_total"] as? Int64, 336_665_673)
        XCTAssertEqual(VozModelState.downloading(progress: 0.4).bridgeValue["progress"] as? Double, 0.4)
        XCTAssertEqual(VozModelState.unsupportedLanguage.bridgeValue["state"] as? String, "unsupported_language")
        XCTAssertTrue(VozModelFiles.supports(languageCode: "de-DE"))
        XCTAssertTrue(VozModelFiles.supports(languageCode: "en"))
        XCTAssertFalse(VozModelFiles.supports(languageCode: "ja-JP"))
        XCTAssertFalse(VozModelFiles.supports(languageCode: nil))
        #endif
    }

    // contract-test: direct surface=gui.apple assertions=apple-on-device-speech.vocabulary-hints
    func testVocabularyIsTrimmedDedupedAndBounded() {
        #if os(iOS)
        let raw: [Any] = ["  OpenMates ", "openmates", "", 42, String(repeating: "x", count: 65), "Voz"]
        XCTAssertEqual(WebShellSpeechBridge.vocabulary(raw), ["OpenMates", "Voz"])
        XCTAssertEqual(WebShellSpeechBridge.vocabulary((0..<150).map { "term\($0)" }).count, 100)
        XCTAssertEqual(WebShellSpeechBridge.vocabulary("not a list"), [])
        #endif
    }

    // contract-test: supporting surface=gui.apple assertions=apple-on-device-speech.default-on-device
    func testFinishWaitEndsWhenTheLastPassNeverCompletes() async {
        #if os(iOS)
        let hung = await VozLiveSession.completes(within: .milliseconds(50)) {
            try? await Task.sleep(for: .seconds(30))
        }
        XCTAssertFalse(hung)
        let quick = await VozLiveSession.completes(within: .seconds(5)) {}
        XCTAssertTrue(quick)
        #endif
    }
}
