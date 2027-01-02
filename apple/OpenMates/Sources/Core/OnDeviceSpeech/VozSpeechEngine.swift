// On-device speech to text with Voz by Desert Ant Labs (desertant.com; the model is based
// on NVIDIA Parakeet, CC BY 4.0). Audio from the web app's microphone capture (16 kHz mono
// PCM16) goes into a live Voz session on this device and live text comes back. No audio
// and no text leaves the device. The SDK's only network use is its licence check (about
// once a month to events.desertant.com: a random install id, the model name and version,
// the SDK version, the platform and the app's bundle id; no audio, no text), which never
// blocks transcription offline.
//
// Specification: specifications/features/apple-on-device-speech/specification.yml
// Assertions: apple-on-device-speech.default-on-device, apple-on-device-speech.vocabulary-hints
// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.audio.on-device-transcription

#if os(iOS)
import DesertAnt
import Foundation
import Voz

/// Configured once, before the first model load.
enum DesertAntSetup {
    /// The production key comes from the build setting `DESERT_ANT_API_KEY` (Info.plist
    /// `DesertAntAPIKey`; empty by default and never committed). Without it the SDK runs in
    /// development mode, which its licence allows for internal testing.
    static let configured: Void = {
        // Keep the SDK off the private Core ML compile option it can enable on newer chips.
        DesertAnt.fasterNeuralEngineCompile = false
        DesertAnt.logLevel = .error
        let key = (Bundle.main.object(forInfoDictionaryKey: "DesertAntAPIKey") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !key.isEmpty, !key.hasPrefix("$(") { DesertAnt.configure(apiKey: key) }
    }()
}

/// One loaded Voz model for the whole app. The first load after a download specialises it
/// for the Neural Engine (10–30 s), so it is loaded as soon as the model is ready, not at the
/// first recording; later loads take a fraction of a second.
actor VozEngine {
    static let shared = VozEngine()
    private var voz: Voz?
    private var folder: URL?
    private var loading: Task<Voz, Error>?
    private var warmed = false

    func load(_ folder: URL) async throws -> Voz {
        if let voz, self.folder == folder { return voz }
        if let loading, self.folder == folder { return try await loading.value }
        self.folder = folder
        voz = nil
        warmed = false
        let task = Task.detached(priority: .utility) { () throws -> Voz in
            _ = DesertAntSetup.configured
            return try Voz(modelDirectory: folder)
        }
        loading = task
        do {
            let loaded = try await task.value
            voz = loaded
            loading = nil
            return loaded
        } catch {
            loading = nil
            self.folder = nil
            throw error
        }
    }

    /// The first recognition after a load is slow and can come back empty. One second of very
    /// quiet noise takes that place, so the person's first words do not. Its text is dropped.
    func warmUp(_ folder: URL) async throws {
        let voz = try await load(folder)
        guard !warmed else { return }
        warmed = true
        let session = voz.liveTranscriber(configuration: Voz.LiveConfiguration())
        let noise = (0..<16_000).map { _ in Float.random(in: -0.001...0.001) }
        _ = await VozLiveSession.completes(within: VozLiveSession.finishTimeout) {
            await session.append(noise, sampleRate: 16_000)
            await session.finish()
        }
    }

    func unload() {
        voz = nil
        warmed = false
        folder = nil
        loading?.cancel()
        loading = nil
    }
}

/// One live transcription (a dictation, or one spoken turn of a call).
final class VozLiveSession: @unchecked Sendable {
    struct Update: Sendable {
        var committed: String
        var tentative: String
        var isFinal: Bool
    }

    enum Purpose: String { case dictation, call }

    private let session: LiveTranscriber
    private let lock = NSLock()
    private var tail: Task<Void, Never>?
    private var last = Update(committed: "", tentative: "", isFinal: false)
    private var forwarding: Task<Void, Never>?

    /// Calls re-read the last seconds twice as often as dictation: the AI hears a turn's
    /// words sooner, which keeps the fast voice path within its latency budget.
    static func start(purpose: Purpose, vocabulary: [String], folder: URL,
                      onUpdate: @escaping @Sendable (Update) -> Void) async throws -> VozLiveSession {
        let voz = try await VozEngine.shared.load(folder)
        var configuration = Voz.LiveConfiguration()
        configuration.vocabulary = vocabulary
        if purpose == .call { configuration.updateInterval = 0.5 }
        return VozLiveSession(session: voz.liveTranscriber(configuration: configuration), onUpdate: onUpdate)
    }

    private init(session: LiveTranscriber, onUpdate: @escaping @Sendable (Update) -> Void) {
        self.session = session
        forwarding = Task { [weak self] in
            for await update in session.updates {
                let mapped = Update(committed: update.committedText, tentative: update.tentativeText,
                                    isFinal: update.isFinal)
                self?.lock.withLock { self?.last = mapped }
                onUpdate(mapped)
                if update.isFinal { break }
            }
        }
    }

    /// 16 kHz mono PCM16 little-endian, as the web app's capture sends it.
    func append(pcm16 data: Data) {
        let samples: [Float] = data.withUnsafeBytes { raw in
            let values = raw.bindMemory(to: Int16.self)
            return values.map { Float(Int16(littleEndian: $0)) / 32_768 }
        }
        guard !samples.isEmpty else { return }
        lock.withLock {
            let previous = tail
            tail = Task { [session] in
                await previous?.value
                await session.append(samples, sampleRate: 16_000)
            }
        }
    }

    /// Longest wait for the last pass. The model is many times faster than speech, so this
    /// only ends a session whose final update never arrives; the text so far is returned.
    static let finishTimeout: Duration = .seconds(8)

    /// No more audio: a last pass commits everything; returns the whole text.
    func finish() async -> String {
        let pending = lock.withLock { tail }
        let forwarding = self.forwarding
        let completed = await Self.completes(within: Self.finishTimeout) { [session] in
            await pending?.value
            await session.finish()
            await forwarding?.value
        }
        if !completed {
            forwarding?.cancel()
            NativeDiagnostics.event("on_device_speech_finish_timeout", category: "on_device_speech", level: .warning)
        }
        let update = lock.withLock { last }
        return [update.committed, update.tentative].filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Runs `work` and reports whether it ended within `limit`. A late `work` keeps running
    /// detached; the caller does not wait for it.
    static func completes(within limit: Duration, _ work: @escaping @Sendable () async -> Void) async -> Bool {
        let once = Once()
        return await withCheckedContinuation { continuation in
            Task {
                await work()
                if once.claim() { continuation.resume(returning: true) }
            }
            Task {
                try? await Task.sleep(for: limit)
                if once.claim() { continuation.resume(returning: false) }
            }
        }
    }

    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var claimed = false
        func claim() -> Bool { lock.withLock { if claimed { return false }; claimed = true; return true } }
    }

    func cancel() {
        forwarding?.cancel()
        let pending = lock.withLock { tail }
        Task { [session] in
            await pending?.value
            await session.finish()
        }
    }
}
#endif
