// The Voz speech model on this device: a pinned set of Core ML files from Hugging Face
// (desert-ant-labs/voz, one exact commit), downloaded in the background after the first
// launch of the web interface, resumable, checked file by file (size and SHA-256) and kept
// out of backups. The download waits for Wi-Fi (or another inexpensive network) until the
// user allows mobile data from the web app. Nothing here sends audio or text anywhere: the
// only network use is fetching these files.
//
// Transfers reuse the offline-model background session (LocalModelBackgroundTransfers), so a
// download continues while the app is suspended and reattaches after relaunch. Staging lives
// under `LocalModels/partial-voz-<revision>` (the offline-model store leaves that prefix
// alone); the finished model moves to `Application Support/OnDeviceSpeech/voz-<revision>`.
//
// Specification: specifications/features/apple-on-device-speech/specification.yml
// Assertions: apple-on-device-speech.model-download, apple-on-device-speech.cloud-fallback

#if os(iOS)
import Foundation

/// The state the web app sees (`speech.status`), mirrored by `NativeSpeechStatus` in
/// frontend/packages/ui/src/services/nativeSpeech.ts.
enum VozModelState: Equatable, Sendable {
    case ready
    case downloading(progress: Double)
    case waitingForWiFi
    case unsupportedLanguage
    case unavailable

    var bridgeValue: [String: Any] {
        switch self {
        case .ready: return ["state": "ready"]
        case .downloading(let progress):
            return ["state": "downloading", "progress": progress, "bytes_total": VozModelFiles.totalBytes]
        case .waitingForWiFi: return ["state": "waiting_for_wifi", "bytes_total": VozModelFiles.totalBytes]
        case .unsupportedLanguage: return ["state": "unsupported_language"]
        case .unavailable: return ["state": "unavailable"]
        }
    }
}

/// The pinned model files (Voz v0.5.0 Core ML set, Hugging Face commit `revision`).
enum VozModelFiles {
    static let revision = "12802bf4e2b5e97e1289b723bc6283b6f1a1ace5"
    static let stagingPrefix = "partial-voz-"
    /// Languages Voz transcribes (it has no language detection of its own).
    static let languages: Set<String> = ["bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it",
                                         "lt", "lv", "mt", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk"]
    private static let entries: [(String, String, Int64)] = [
        ("decoder.mlmodelc/analytics/coremldata.bin", "cc2be0dbcd0c7d8d915aa3621869ea074791c432ba7b4bb6e029c483087f7189", 243),
        ("decoder.mlmodelc/coremldata.bin", "2d7a5210e91e4e3b25c547db4b76ea14bf769db9f71e7659c027008041e38d2d", 1093),
        ("decoder.mlmodelc/metadata.json", "798639c54e4eb71bcfa5dbc15b62c0a341c37b265d1a9c879c28a40b06549875", 18528),
        ("decoder.mlmodelc/model.mil", "1f331acb4a4bb999c792db0a3725d790c046311ab9941ddbe0ee7e3418ae1e14", 99410),
        ("decoder.mlmodelc/weights/weight.bin", "12ab4cbb83155dbaf3d9832f524c23b803e3e266863d9c6f3d58e1d88577e130", 12277132),
        ("embedding.f16", "07163e5f6f8a68f9ffeed7a8ff770c68098c2db216232321912188bd614b9a72", 10487040),
        ("encoder.mlmodelc/analytics/coremldata.bin", "983e1e4e31f6ef386fba8d35202984c6ec11ff688f62cf3fde57dd957d40ff27", 243),
        ("encoder.mlmodelc/coremldata.bin", "02327c1dc4dc362dfcb1061f785a24ee3bcb86853ecaa818511ae71ca2e2a0b8", 430),
        ("encoder.mlmodelc/metadata.json", "81e00f4d507edf2e6d045a9826362f3c6e314e60ef16a28aef4c99d693876991", 2739),
        ("encoder.mlmodelc/model.mil", "974c88c39c840c21b031f10529943516d1d8469535f0ddc3571cddaab29574e4", 820490),
        ("encoder.mlmodelc/weights/weight.bin", "72b6e867cb3176cea36fc1410622b7bfd50043e80eafbaab03ae0a53382908c2", 312039808),
        ("mel.mlmodelc/analytics/coremldata.bin", "d1cabbea932a1be1b53a1adc0d434d5a7a1f097d9679d3d995183238773de472", 243),
        ("mel.mlmodelc/coremldata.bin", "e6598e764b01f8ba06fa787f2bc22d7707f97c2954492d77a2736800fd006f5d", 405),
        ("mel.mlmodelc/metadata.json", "6be5be2c02370c3a218b712046ea50c8486f4e20fd70558458d5980d1c296e53", 2215),
        ("mel.mlmodelc/model.mil", "aae23c58b6aa3093063f75a392d9f44deb324804c3fbb58fa3e55bb7f371ece1", 9728),
        ("mel.mlmodelc/weights/weight.bin", "34f8a1bcf01e6a6ae053efe012cd189e0c38e9dca65660f199740ce9a0958f95", 826688),
        ("meta.json", "2b5fa951d70cbbab49fccf31836521be8305d0d9557b9bedf45cc8dcdc61b53b", 584),
        ("vocab.json", "3eb2f73e8853dce5156c2ed97c0b1bb84eb4ebd201eb1761d15977fc1ea31490", 78654),    ]
    static let files: [LocalModelFile] = entries.map { path, sha, size in
        LocalModelFile(path: path,
                       url: URL(string: "https://huggingface.co/desert-ant-labs/voz/resolve/\(revision)/\(path)")!,
                       sha256: sha, sizeBytes: size)
    }
    static let totalBytes: Int64 = files.reduce(0) { $0 + $1.sizeBytes }
    /// URL prefix the background session keeps off mobile data until the user allows it.
    static let urlPrefix = "https://huggingface.co/desert-ant-labs/voz/resolve/\(revision)/"

    static func supports(languageCode: String?) -> Bool {
        guard let code = languageCode?.lowercased().split(separator: "-").first else { return false }
        return languages.contains(String(code))
    }
}

@MainActor
final class VozModelStore {
    static let shared = VozModelStore()

    private(set) var state: VozModelState = .unavailable
    private var listeners: [UUID: (VozModelState) -> Void] = [:]
    private var job: Task<Void, Never>?
    private let defaults = UserDefaults.standard
    private static let cellularKey = "openmates.onDeviceSpeech.allowCellular.\(VozModelFiles.revision)"

    private let modelsRoot = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("LocalModels", isDirectory: true)
    private let speechRoot = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("OnDeviceSpeech", isDirectory: true)

    /// The installed model folder, or nil while it is not complete on this device.
    var folder: URL? { state == .ready ? installed : nil }
    private var installed: URL { speechRoot.appendingPathComponent("voz-\(VozModelFiles.revision)", isDirectory: true) }
    private var staging: URL { modelsRoot.appendingPathComponent(VozModelFiles.stagingPrefix + VozModelFiles.revision, isDirectory: true) }
    private var marker: URL { installed.appendingPathComponent(".installed") }

    private init() {
        LocalModelNetworkPolicy.setAllowsExpensive(defaults.bool(forKey: Self.cellularKey),
                                                   forURLPrefix: VozModelFiles.urlPrefix)
    }

    @discardableResult
    func observe(_ listener: @escaping (VozModelState) -> Void) -> UUID {
        let id = UUID()
        listeners[id] = listener
        return id
    }
    func stopObserving(_ id: UUID) { listeners[id] = nil }

    /// Starts (or continues) the download unless the model is already here. Safe to call often.
    func prepare(languageCode: String? = Locale.preferredLanguages.first) {
        guard VozModelFiles.supports(languageCode: languageCode) else { set(.unsupportedLanguage); return }
        if job != nil { return }
        if isInstalled() {
            set(.ready)
            return
        }
        set(.downloading(progress: 0))
        job = Task { [weak self] in await self?.download() }
    }

    /// The user allowed mobile data for this model (web app, `speech.download`).
    func allowCellular() {
        defaults.set(true, forKey: Self.cellularKey)
        LocalModelNetworkPolicy.setAllowsExpensive(true, forURLPrefix: VozModelFiles.urlPrefix)
        guard state != .ready, let running = job else { prepare(); return }
        // Transfers already queued keep their Wi-Fi-only request: restart them. Verified
        // files stay in staging; only the partial bytes of the current file are fetched again.
        running.cancel()
        Task { [weak self] in
            await running.value
            self?.job = nil
            self?.prepare()
        }
    }

    /// The model failed to load (damaged files): remove it so the next prepare downloads it again.
    func discardInstalled() {
        try? FileManager.default.removeItem(at: installed)
        job = nil
        set(.unavailable)
    }

    private func isInstalled() -> Bool {
        guard (try? String(contentsOf: marker, encoding: .utf8)) == VozModelFiles.revision else { return false }
        // Checksums were verified at install; a size check per launch catches truncation cheaply.
        return VozModelFiles.files.allSatisfy { file in
            let values = try? installed.appendingPathComponent(file.path)
                .resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
            return values?.isRegularFile == true && Int64(values?.fileSize ?? -1) == file.sizeBytes
        }
    }

    private func set(_ value: VozModelState) {
        guard value != state else { return }
        state = value
        for listener in listeners.values { listener(value) }
    }

    private func download() async {
        let staging = self.staging, installed = self.installed, speechRoot = self.speechRoot, root = modelsRoot
        let total = VozModelFiles.totalBytes
        do {
            try Self.prepareDirectory(root)
            try Self.prepareDirectory(staging)
            let remaining = await Task.detached(priority: .utility) {
                VozModelFiles.files.filter { !Self.verified($0, in: staging) }
            }.value
            let remainingBytes = remaining.reduce(Int64(0)) { $0 + $1.sizeBytes }
            try LocalModelStoragePolicy.check(at: root, remainingBytes: remainingBytes,
                                              largestFile: remaining.map(\.sizeBytes).max() ?? 0,
                                              reserveBytes: 1_073_741_824)
            var done = total - remainingBytes
            let downloader = LocalModelBackgroundDownloader()
            for file in remaining {
                try Task.checkCancellation()
                let destination = staging.appendingPathComponent(file.path)
                try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
                let before = done
                try await downloader.download(file, to: destination, progress: { [weak self] bytes in
                    let fraction = min(0.99, Double(before + bytes) / Double(total))
                    Task { @MainActor in self?.downloadProgress(fraction) }
                }, status: { [weak self] status in
                    Task { @MainActor in self?.transferStatus(status, progress: Double(before) / Double(total)) }
                })
                try await Task.detached(priority: .utility) { try LocalModelDisk.verify(file, at: destination) }.value
                done += file.sizeBytes
            }
            downloader.finishProcessing(in: staging)
            try Self.prepareDirectory(speechRoot)
            try? FileManager.default.removeItem(at: installed)
            try FileManager.default.moveItem(at: staging, to: installed)
            try VozModelFiles.revision.write(to: installed.appendingPathComponent(".installed"), atomically: true, encoding: .utf8)
            NativeDiagnostics.event("on_device_speech_model_installed", category: "on_device_speech", flags: [:])
            job = nil
            set(.ready)
        } catch is CancellationError {
            job = nil
        } catch {
            // A checksum mismatch removes that file only; the next prepare fetches it again.
            NativeDiagnostics.event("on_device_speech_model_failed", category: "on_device_speech",
                                    level: .warning,
                                    flags: ["checksum": (error as? LocalModelInstallError) == .checksumMismatch,
                                            "space": (error as? LocalModelInstallError) == .insufficientSpace])
            job = nil
            set(.unavailable)
        }
    }

    private func downloadProgress(_ fraction: Double) {
        guard job != nil else { return }
        set(.downloading(progress: (fraction * 100).rounded() / 100))
    }

    private func transferStatus(_ status: LocalModelTransferStatus, progress: Double) {
        guard job != nil else { return }
        switch status {
        case .waitingForConnection: set(.waitingForWiFi)
        case .retrying, .transferring:
            if case .waitingForWiFi = state { set(.downloading(progress: progress)) }
        }
    }

    nonisolated private static func verified(_ file: LocalModelFile, in staging: URL) -> Bool {
        let url = staging.appendingPathComponent(file.path)
        guard FileManager.default.fileExists(atPath: url.path) else { return false }
        do { try LocalModelDisk.verify(file, at: url); return true }
        catch { try? FileManager.default.removeItem(at: url); return false }
    }

    nonisolated private static func prepareDirectory(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var excluded = url
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try excluded.setResourceValues(values)
    }
}
#endif
