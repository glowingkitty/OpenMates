// On-device speech to text for the web interface: the `speech.*` messages of the native
// bridge. The web side lives in frontend/packages/ui/src/services/nativeSpeech.ts. The page
// sends 16 kHz mono PCM16 chunks (base64) of its own microphone capture; Voz transcribes
// them on this device and live text goes back through `window.__openmatesNativeSpeech`.
// No audio and no text is sent anywhere from here, and nothing is logged beyond counts.
//
//   speech.status                      -> {state, progress?, bytes_total?}
//   speech.download {allow_cellular}   -> {state, ...}  (the user allowed mobile data)
//   speech.start {purpose, vocabulary} -> {session_id}
//   speech.append {session_id, audio}  -> {ok}
//   speech.finish {session_id}         -> {text}
//   speech.cancel {session_id}         -> {ok}
//   pushed: {kind: "status", status} and {kind: "update", session_id, committed, tentative, final}
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-on-device-speech/specification.yml
// Assertions: apple-on-device-speech.default-on-device, apple-on-device-speech.cloud-fallback,
//   apple-on-device-speech.model-download, apple-on-device-speech.vocabulary-hints

#if os(iOS)
import Foundation
import WebKit

@MainActor
final class WebShellSpeechBridge {
    /// One chunk is about 0.1–0.3 s of audio; a much larger one is not from the capture.
    private static let maxChunkBase64 = 262_144
    private static let maxSessions = 4
    private static let maxVocabulary = 100
    private static let maxTermLength = 64

    private weak var webView: WKWebView?
    private var sessions: [String: VozLiveSession] = [:]
    private var order: [String] = []
    private var observer: UUID?

    init(webView: WKWebView) {
        self.webView = webView
        observer = VozModelStore.shared.observe { [weak self] state in
            self?.push(["kind": "status", "status": state.bridgeValue])
            if state == .ready { Self.preload() }
        }
        // First launch of the web interface: start the background download right away.
        VozModelStore.shared.prepare()
        if VozModelStore.shared.state == .ready { Self.preload() }
    }

    /// The first load specialises the model for the Neural Engine (10–30 s): do it before
    /// the first recording, not during it.
    private static func preload() {
        guard let folder = VozModelStore.shared.folder else { return }
        Task.detached(priority: .utility) {
            do { _ = try await VozEngine.shared.load(folder) }
            catch {
                NativeDiagnostics.event("on_device_speech_preload_failed", category: "on_device_speech", level: .warning)
            }
        }
    }

    /// Handles one `speech.*` message; the caller already checked the frame's origin.
    func handle(_ type: String, body: [String: Any], reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        switch type {
        case "speech.status":
            VozModelStore.shared.prepare()
            reply(VozModelStore.shared.state.bridgeValue, nil)
        case "speech.download":
            if body["allow_cellular"] as? Bool == true { VozModelStore.shared.allowCellular() }
            else { VozModelStore.shared.prepare() }
            reply(VozModelStore.shared.state.bridgeValue, nil)
        case "speech.start":
            start(body, reply: reply)
        case "speech.append":
            guard let id = body["session_id"] as? String, let session = sessions[id] else {
                reply(nil, "unknown-session"); return
            }
            guard let audio = body["audio"] as? String, audio.count <= Self.maxChunkBase64,
                  let data = Data(base64Encoded: audio), data.count % 2 == 0 else {
                reply(nil, "invalid-audio"); return
            }
            session.append(pcm16: data)
            reply(["ok": true], nil)
        case "speech.finish":
            guard let id = body["session_id"] as? String, let session = remove(id) else {
                reply(nil, "unknown-session"); return
            }
            Task { @MainActor in
                let text = await session.finish()
                reply(["text": text], nil)
            }
        case "speech.cancel":
            if let id = body["session_id"] as? String { remove(id)?.cancel() }
            reply(["ok": true], nil)
        default:
            reply(nil, "unknown-type")
        }
    }

    private func start(_ body: [String: Any], reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let folder = VozModelStore.shared.folder else { reply(nil, "model-unavailable"); return }
        guard let raw = body["purpose"] as? String, let purpose = VozLiveSession.Purpose(rawValue: raw) else {
            reply(nil, "invalid-purpose"); return
        }
        let vocabulary = Self.vocabulary(body["vocabulary"])
        let id = UUID().uuidString
        // A page that reloaded mid-recording leaves sessions behind: keep only the newest few.
        while order.count >= Self.maxSessions, let oldest = order.first { remove(oldest)?.cancel() }
        order.append(id)
        Task { @MainActor [weak self] in
            do {
                let session = try await VozLiveSession.start(purpose: purpose, vocabulary: vocabulary, folder: folder) { update in
                    Task { @MainActor in
                        self?.push(["kind": "update", "session_id": id, "committed": update.committed,
                                    "tentative": update.tentative, "final": update.isFinal])
                    }
                }
                guard let self, self.order.contains(id) else { session.cancel(); reply(nil, "cancelled"); return }
                self.sessions[id] = session
                NativeDiagnostics.event("on_device_speech_session_started", category: "on_device_speech",
                                        flags: ["call": purpose == .call], counts: ["vocabulary": vocabulary.count])
                reply(["session_id": id], nil)
            } catch {
                self?.order.removeAll { $0 == id }
                NativeDiagnostics.event("on_device_speech_start_failed", category: "on_device_speech", level: .warning)
                reply(nil, "start-failed")
            }
        }
    }

    @discardableResult
    private func remove(_ id: String) -> VozLiveSession? {
        order.removeAll { $0 == id }
        return sessions.removeValue(forKey: id)
    }

    static func vocabulary(_ value: Any?) -> [String] {
        guard let terms = value as? [Any] else { return [] }
        var seen = Set<String>()
        var result: [String] = []
        for case let term as String in terms {
            let trimmed = term.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, trimmed.count <= maxTermLength, seen.insert(trimmed.lowercased()).inserted else { continue }
            result.append(trimmed)
            if result.count == maxVocabulary { break }
        }
        return result
    }

    private func push(_ message: [String: Any]) {
        webView?.callAsyncJavaScript("window.__openmatesNativeSpeech?.(m);", arguments: ["m": message],
                                     in: nil, in: .page) { result in
            if case .failure = result {
                NativeDiagnostics.event("on_device_speech_push_failed", category: "on_device_speech", level: .warning)
            }
        }
    }
}
#endif
