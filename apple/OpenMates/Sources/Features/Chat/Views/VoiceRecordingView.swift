// Voice recording input — record audio messages directly in chat.
// Mirrors RecordAudio.svelte: start/stop/cancel, duration timer, waveform.
// Specification: specifications/features/message-input/specification.yml
// Assertions: message-input.recording.lifecycle, message-input.privacy-context

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/enter_message/RecordAudio.svelte
// CSS:     RecordAudio.svelte <style>
// i18n:    enter_message.record_audio.{recording,enter_to_finish_escape_to_cancel,
//          allow_microphone_access,microphone_blocked,cancel,finish}
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI
import AVFoundation

final class AudioRecordingFileWriter: @unchecked Sendable {
    static let maximumPendingBuffers = 24

    // Access and close only on the serialized writer queue.
    private var file: AVAudioFile?
    private let queue = DispatchQueue(label: "org.openmates.audio-recording-writer", qos: .userInitiated)
    private let stateLock = NSLock()
    private var pendingBufferCount = 0
    private var acceptingBuffers = true
    private var writeFailed = false

    init(url: URL, sourceFormat: AVAudioFormat) throws {
        file = try VoiceRecorder.makeAACRecordingFile(at: url, sourceFormat: sourceFormat)
    }

    func enqueue(_ source: AVAudioPCMBuffer) -> Bool {
        guard let copy = Self.copyBuffer(source) else {
            stateLock.lock()
            writeFailed = true
            stateLock.unlock()
            return false
        }
        stateLock.lock()
        guard acceptingBuffers else { stateLock.unlock(); return false }
        guard pendingBufferCount < Self.maximumPendingBuffers else {
            writeFailed = true
            stateLock.unlock()
            return false
        }
        pendingBufferCount += 1
        // Schedule before releasing the finish fence: every accepted buffer
        // must precede the queue's close operation, including the final tap.
        queue.async { [self] in
            do {
                guard let file else { completeBuffer(failed: true); return }
                try file.write(from: copy)
                completeBuffer(failed: false)
            } catch {
                completeBuffer(failed: true)
            }
        }
        stateLock.unlock()
        return true
    }

    func finish() -> Bool {
        stateLock.lock()
        acceptingBuffers = false
        stateLock.unlock()
        // AVAudioFile writes the AAC container trailer on close. Finish must
        // publish a playable file even while the writer/tap remains retained.
        queue.sync { file = nil }
        stateLock.lock()
        let succeeded = !writeFailed && pendingBufferCount == 0
        stateLock.unlock()
        return succeeded
    }

    private func completeBuffer(failed: Bool) {
        stateLock.lock()
        pendingBufferCount = max(0, pendingBufferCount - 1)
        writeFailed = writeFailed || failed
        stateLock.unlock()
    }

    private static func copyBuffer(_ source: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard source.format.commonFormat == .pcmFormatFloat32,
              !source.format.isInterleaved,
              let sourceChannels = source.floatChannelData,
              let copy = AVAudioPCMBuffer(
                pcmFormat: source.format,
                frameCapacity: source.frameLength
              ),
              let destinationChannels = copy.floatChannelData else { return nil }
        copy.frameLength = source.frameLength
        let byteCount = Int(source.frameLength) * MemoryLayout<Float>.size
        for channel in 0..<Int(source.format.channelCount) {
            memcpy(destinationChannels[channel], sourceChannels[channel], byteCount)
        }
        return copy
    }
}

final class OrderedRealtimePCMForwarder: @unchecked Sendable {
    private struct Chunk: Sendable {
        let samples: [Float]
        let sampleRate: Double
    }

    private let continuation: AsyncStream<Chunk>.Continuation
    private let consumer: Task<Void, Never>
    private let onFailure: @Sendable () async -> Void

    init(
        client: AudioRealtimeTranscriptionClient,
        chatID: String?,
        beforeRemoteStart: (@MainActor @Sendable () async throws -> Void)? = nil,
        onFailure: @escaping @Sendable () async -> Void
    ) {
        var streamContinuation: AsyncStream<Chunk>.Continuation?
        let stream = AsyncStream<Chunk>(bufferingPolicy: .bufferingNewest(96)) {
            streamContinuation = $0
        }
        continuation = streamContinuation!
        self.onFailure = onFailure
        consumer = Task {
            do {
                // Caller-owned confirmed draft allocation bookkeeping must
                // complete before any online authentication/socket/audio.
                try await beforeRemoteStart?()
                try Task.checkCancellation()
                try await client.start(chatID: chatID)
                for await chunk in stream {
                    try await client.append(samples: chunk.samples, sourceSampleRate: chunk.sampleRate)
                }
                await client.finish()
            } catch {
                await onFailure()
            }
        }
    }

    func append(samples: [Float], sampleRate: Double) {
        if case .dropped = continuation.yield(Chunk(samples: samples, sampleRate: sampleRate)) {
            Task { await onFailure() }
        }
    }

    func finish() {
        continuation.finish()
    }

    func cancel() {
        continuation.finish()
        consumer.cancel()
    }

    deinit {
        continuation.finish()
        consumer.cancel()
    }
}

@MainActor
final class AudioRecordingRealtimeSession {
    typealias PresentationHandler = @MainActor @Sendable (_ transcript: String, _ isConnecting: Bool) -> Void

    private var liveTranscript = ""
    private var isConnecting = false
    private var presentationHandler: PresentationHandler?
    private var rawTranscriptHandler: (@MainActor @Sendable (String) -> Void)?
    private var rawTranscript: String?

    private(set) var usesLocalTranscription = false
    private(set) var failure: AudioRealtimeTranscriptionError?
    private var generation = UUID()
    private var client: AudioRealtimeTranscriptionClient?
    private var pcmForwarder: OrderedRealtimePCMForwarder?
    private var resultWaiters: [UUID: CheckedContinuation<AudioRecordingRealtimeResult?, Never>] = [:]
    private var settledResult: AudioRecordingRealtimeResult??
    private let speechRuntime: AssistantSpeechAppRuntime
    private let isTranscriptionOff: @MainActor () -> Bool
    private var recordingReservation: UUID?
    private var captureFinished = false
    private var cancellation: Task<Void, Never>?
    private var hasBegun = false
    private let finishTimeout: Duration
    private var finishTimeoutTask: Task<Void, Never>?

    init(finishTimeout: Duration = .seconds(8), speechRuntime: AssistantSpeechAppRuntime = .shared,
         isTranscriptionOff: @escaping @MainActor () -> Bool = {
             LocalModelStore.shared.recordingTranscriptionPreference == .off
         }) {
        self.finishTimeout = finishTimeout
        self.speechRuntime = speechRuntime
        self.isTranscriptionOff = isTranscriptionOff
    }

    deinit {
        guard let recordingReservation else { return }
        let runtime = speechRuntime
        let client = client
        Task { @MainActor in
            await client?.cancel()
            runtime.endRecording(recordingReservation)
        }
    }

    @discardableResult private func reserveRecording() -> Bool {
        guard let reservation = speechRuntime.tryBeginRecording() else { return false }
        recordingReservation = reservation
        captureFinished = false
        return true
    }

    private func releaseRecordingIfTerminal() {
        guard captureFinished, settledResult != nil, let recordingReservation else { return }
        self.recordingReservation = nil
        speechRuntime.endRecording(recordingReservation)
    }

    func begin(
        authManager: AuthManager,
        chatID: String?,
        purpose: AudioRealtimeTranscriptionClient.Purpose = .chat,
        beforeRemoteStart: (@MainActor @Sendable () async throws -> Void)? = nil,
        presentationHandler: @escaping PresentationHandler
    ) {
        // Chat and welcome composers create one session per capture.
        guard !hasBegun else { return }
        hasBegun = true
        guard reserveRecording() else {
            settledResult = .some(nil)
            presentationHandler("", false)
            return
        }
        let token = UUID(); generation = token
        self.presentationHandler = presentationHandler
        liveTranscript = ""
        isConnecting = true
        presentationHandler("", true)
        settledResult = nil
        resultWaiters = [:]
        rawTranscript = nil
        rawTranscriptHandler = nil

        let client = AudioRealtimeTranscriptionClient.live(authManager: authManager, purpose: purpose) { [weak self] event in
            guard let self, await self.generation == token else { return }
            await self.receive(event)
        }
        self.client = client
        usesLocalTranscription = client.usesLocalTranscription || client.transcriptionDisabled
        if client.transcriptionDisabled {
            // Off retains the capture reservation until mic stop, while no PCM
            // forwarder/authentication/decoder is started. Its typed result also
            // suppresses the attachment pipeline's automatic batch fallback.
            settle(.transcriptionDisabled)
            return
        }
        pcmForwarder = OrderedRealtimePCMForwarder(client: client, chatID: chatID,
            beforeRemoteStart: client.usesLocalTranscription ? nil : beforeRemoteStart) { [weak self, weak client] in
            await client?.cancel()
            guard let self, await self.generation == token else { return }
            await self.settle(nil)
        }
    }

    nonisolated func append(samples: [Float], sampleRate: Double) {
        Task { @MainActor [weak self] in
            self?.pcmForwarder?.append(samples: samples, sampleRate: sampleRate)
        }
    }

    func finish() {
        captureFinished = true
        pcmForwarder?.finish()
        releaseRecordingIfTerminal()
        guard settledResult == nil else { return }
        // Local decoding can take longer than a server correction. Wait for its
        // actual terminal result, never publish a truncated partial as final.
        guard !usesLocalTranscription else { return }
        finishTimeoutTask?.cancel()
        finishTimeoutTask = Task { @MainActor [weak self, finishTimeout] in
            try? await Task.sleep(for: finishTimeout)
            guard !Task.isCancelled, let self else { return }
            if let rawTranscript = self.rawTranscript, !rawTranscript.isEmpty {
                self.settle(AudioRecordingRealtimeResult(
                    title: nil,
                    transcript: rawTranscript,
                    transcriptOriginal: rawTranscript,
                    transcriptCorrected: nil,
                    useCorrected: false,
                    model: AudioRealtimeTranscriptionClient.model,
                    correctionModel: nil
                ))
            } else {
                self.settle(nil)
            }
        }
    }

    func cancel() async {
        if let cancellation { await cancellation.value; return }
        generation = UUID()
        pcmForwarder?.cancel()
        pcmForwarder = nil
        let cancellation = Task { [client] in _ = await client?.cancel() }
        self.cancellation = cancellation
        await cancellation.value
        captureFinished = true
        settle(nil)
        releaseRecordingIfTerminal()
    }

    func awaitResult() async -> AudioRecordingRealtimeResult? {
        guard !Task.isCancelled else { return nil }
        if isTranscriptionOff() {
            // A preference change can happen after a failed result was settled.
            // Drain any old client before suppressing the attachment fallback.
            await client?.cancel()
            settle(.transcriptionDisabled)
            return .transcriptionDisabled
        }
        if let settledResult { return settledResult }
        let waiterID = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                if Task.isCancelled {
                    continuation.resume(returning: nil)
                } else {
                    resultWaiters[waiterID] = continuation
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard let self else { return }
                resultWaiters.removeValue(forKey: waiterID)?.resume(returning: nil)
                if usesLocalTranscription, resultWaiters.isEmpty { await cancel() }
            }
        }
    }

    func observeRawTranscript(_ handler: @escaping @MainActor @Sendable (String) -> Void) {
        rawTranscriptHandler = handler
        if let rawTranscript { handler(rawTranscript) }
    }

    private func receive(_ event: AudioRealtimeTranscriptionClient.Event) async {
        switch event {
        case .status(.connecting):
            isConnecting = true
            presentationHandler?(liveTranscript, true)
        case .status(.listening):
            isConnecting = false
            presentationHandler?(liveTranscript, false)
        case .status(.correcting):
            isConnecting = false
            presentationHandler?(liveTranscript, false)
        case .status(.failed(let error)):
            failure = error
            settle(nil)
        case .status(.cancelled):
            settle(nil)
        case .status(.completed):
            break
        case .transcript(let transcript):
            liveTranscript = transcript
            // Delta events are already visible to the user. Preserve the latest
            // nonempty text when the server omits a terminal correction event.
            if !transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                rawTranscript = transcript
            }
            presentationHandler?(transcript, false)
        case .transcriptionDone(let result):
            liveTranscript = result.transcript
            if !result.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                rawTranscript = result.transcript
            }
            rawTranscriptHandler?(result.transcript)
            presentationHandler?(result.transcript, false)
        case .correctionDone(let correction):
            liveTranscript = correction.transcript
            presentationHandler?(correction.transcript, false)
            settle(AudioRecordingRealtimeResult(
                title: correction.title,
                transcript: correction.transcript,
                transcriptOriginal: correction.transcriptOriginal,
                transcriptCorrected: correction.transcriptCorrected,
                useCorrected: correction.useCorrected,
                model: correction.model,
                correctionModel: correction.correctionModel
            ))
        }
    }

    #if DEBUG
    func beginLocalRecordingForTesting() {
        guard !hasBegun else { return }
        hasBegun = true
        guard reserveRecording() else { return }
        usesLocalTranscription = true
    }
    func receiveForTesting(_ event: AudioRealtimeTranscriptionClient.Event) async {
        await receive(event)
    }
    #endif

    private func settle(_ result: AudioRecordingRealtimeResult?) {
        guard settledResult == nil else { return }
        let result: AudioRecordingRealtimeResult? = isTranscriptionOff() ? .transcriptionDisabled : result
        finishTimeoutTask?.cancel()
        finishTimeoutTask = nil
        settledResult = .some(result)
        releaseRecordingIfTerminal()
        isConnecting = false
        presentationHandler?(liveTranscript, false)
        let waiters = resultWaiters
        resultWaiters = [:]
        waiters.values.forEach { $0.resume(returning: result) }
    }
}

@MainActor
enum MicPermissionState: Equatable {
    case unknown
    case granted
    case denied
}

@MainActor
final class VoiceRecorder: ObservableObject {
    static let waveformSampleCount = 64
    static let waveformSampleInterval: TimeInterval = 0.05
    static let waveformMinimumVisibleLevel = 0.04

    // RecordAudio.svelte reads frequencyBinCount samples from a 256-point analyser.
    nonisolated private static let waveformAnalysisSampleCount = 128
    nonisolated private static let waveformMinimumDecibels: Float = -46
    nonisolated private static let waveformMaximumDecibels: Float = -18

    @Published var isRecording = false
    @Published var duration: TimeInterval = 0
    @Published var error: String?
    @Published private(set) var recordingAdmissionRejected = false
    private let recordingAdmission: @MainActor () -> Bool
    @Published private(set) var waveformSamples = Array(
        repeating: 0.0,
        count: VoiceRecorder.waveformSampleCount
    )

    private var recordingWriter: AudioRecordingFileWriter?
    private var audioEngine: AVAudioEngine?
    private var pcmHandler: (@Sendable ([Float], Double) -> Void)?
    private var durationTask: Task<Void, Never>?
    private var recordingURL: URL?
    private var recordedWaveformLevels: [Double] = []
    #if DEBUG && targetEnvironment(simulator)
    private var didSimulateInputStartFailure = false
    private var simulatesTransientInputStartFailure: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-test-dictation-transient-input-failure")
    }
    #endif

    init(recordingAdmission: @escaping @MainActor () -> Bool = {
        !AssistantSpeechAppRuntime.shared.hasLiveCallReservation
    }) { self.recordingAdmission = recordingAdmission }

    deinit {
        durationTask?.cancel()
    }

    var microphonePermission: MicPermissionState {
        #if DEBUG && targetEnvironment(simulator)
        if simulatesTransientInputStartFailure { return .granted }
        #endif
        #if os(iOS)
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: return .granted
        case .denied: return .denied
        default: return .unknown
        }
        #elseif os(macOS)
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return .granted
        case .denied, .restricted: return .denied
        default: return .unknown
        }
        #else
        return .granted
        #endif
    }

    func requestPermission() async -> Bool {
        guard recordingAdmission() else {
            recordingAdmissionRejected = true
            return false
        }
        recordingAdmissionRejected = false
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-test-mic-request-granted") {
            return true
        }
        #endif
        #if os(iOS)
        return await withCheckedContinuation { continuation in
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                continuation.resume(returning: granted)
            }
        }
        #elseif os(macOS)
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return true
        case .notDetermined:
            return await withCheckedContinuation { continuation in
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    continuation.resume(returning: granted)
                }
            }
        case .denied, .restricted:
            return false
        @unknown default:
            return false
        }
        #else
        return true
        #endif
    }

    func startRecording() {
        guard !isRecording else { return }
        guard recordingAdmission() else {
            recordingAdmissionRejected = true
            error = AppStrings.recordingBlockedByCall
            return
        }
        recordingAdmissionRejected = false
        error = nil
        resetWaveform()
        recordedWaveformLevels = []
        #if DEBUG && targetEnvironment(simulator)
        if simulatesTransientInputStartFailure, !didSimulateInputStartFailure {
            didSimulateInputStartFailure = true
            error = AppStrings.microphoneBlocked
            return
        }
        #endif
        #if DEBUG
        if isUITestSimulatedRecording {
            isRecording = true
            duration = 1
            return
        }
        #endif
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default)
            try session.setActive(true)
        } catch {
            NativeDiagnostics.failure("dictation_audio_session_failed", category: "apple_composer", level: .warning, error: error)
            self.error = AppStrings.microphoneBlocked
            return
        }
        #endif

        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("recording_\(UUID().uuidString.lowercased()).m4a")
        recordingURL = url

        do {
            try startPCMInputTap(writingTo: url)
            isRecording = true
            duration = 0

            durationTask = Task { @MainActor [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(100))
                    guard let self, self.isRecording, !Task.isCancelled else { return }
                    self.duration += 0.1
                }
            }
        } catch {
            NativeDiagnostics.failure("dictation_audio_input_failed", category: "apple_composer", level: .warning, error: error)
            stopPCMInputTap()
            try? FileManager.default.removeItem(at: url)
            recordingURL = nil
            stopTimersAndWaveform()
            self.error = error.localizedDescription
        }
    }

    func stopRecording() -> URL? {
        guard isRecording else {
            stopTimersAndWaveform()
            return nil
        }
        #if DEBUG
        if isUITestSimulatedRecording {
            isRecording = false
            stopTimersAndWaveform()
            if isUITestFailedOutput {
                error = AppStrings.uploadProgressError
                return nil
            }
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("recording-ui-test.m4a")
            if isUITestGuestLocalRecording || ComposerDictationCapture.isFixture {
                guard Self.writeUITestRecording(to: url) else { return nil }
            }
            return url
        }
        #endif
        let writerSucceeded = stopPCMInputTap()
        isRecording = false
        stopTimersAndWaveform()
        guard writerSucceeded,
              let recordingURL,
              let fileSize = try? recordingURL.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              fileSize > 0 else {
            if let recordingURL {
                try? FileManager.default.removeItem(at: recordingURL)
            }
            self.recordingURL = nil
            error = AppStrings.uploadProgressError
            return nil
        }
        // Ownership passes to the composer. Cancelling a later recording must
        // never remove a completed file that is uploading or awaiting retry.
        self.recordingURL = nil
        return recordingURL
    }

    func cancelRecording() {
        stopPCMInputTap()
        if let recordingURL {
            try? FileManager.default.removeItem(at: recordingURL)
        }
        isRecording = false
        stopTimersAndWaveform()
        duration = 0
        recordingURL = nil
    }

    nonisolated static func normalizedWaveformLevel(forAveragePower averagePower: Float) -> Double {
        guard averagePower.isFinite, averagePower > waveformMinimumDecibels else { return 0 }
        let decibelRange = waveformMaximumDecibels - waveformMinimumDecibels
        let normalized = (averagePower - waveformMinimumDecibels) / decibelRange
        return Double(min(1, max(0, normalized)))
    }

    func appendLocalWaveformLevel(_ normalizedLevel: Double) {
        let level = min(1, max(0, normalizedLevel))
        waveformSamples = Array(waveformSamples.dropFirst()) + [level]
        recordedWaveformLevels.append(level)
    }

    func setPCMHandler(_ handler: (@Sendable ([Float], Double) -> Void)?) {
        pcmHandler = handler
    }

    func recordingWaveform(duration: TimeInterval) -> AudioRecordingWaveform? {
        AudioRecordingWaveform(normalizedLevels: recordedWaveformLevels, duration: duration)
    }

    func resetWaveform() {
        waveformSamples = Array(repeating: 0, count: Self.waveformSampleCount)
    }

    private func startPCMInputTap(writingTo url: URL) throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate.isFinite, format.sampleRate > 0, format.channelCount > 0 else {
            throw AudioRealtimeTranscriptionError.invalidAudioFormat
        }
        let writer = try AudioRecordingFileWriter(url: url, sourceFormat: format)
        // AVAudioEngine invokes this block on its realtime queue. Constructing it
        // outside MainActor isolation prevents Swift's executor check from
        // trapping before the first microphone buffer can be processed.
        let tap = Self.makePCMInputTapHandler(
            writer: writer,
            handler: pcmHandler,
            recorder: self
        )
        input.installTap(onBus: 0, bufferSize: 1_024, format: format, block: tap)
        audioEngine = engine
        recordingWriter = writer
        engine.prepare()
        try engine.start()
    }

    // contract-implementation: message-input.recording.lifecycle
    nonisolated static func makePCMInputTapHandler(
        writer: AudioRecordingFileWriter,
        handler: (@Sendable ([Float], Double) -> Void)?,
        recorder: VoiceRecorder
    ) -> @Sendable (AVAudioPCMBuffer, AVAudioTime) -> Void {
        { [weak recorder] buffer, _ in
            _ = writer.enqueue(buffer)
            guard let samples = Self.monoSamples(from: buffer), !samples.isEmpty else { return }
            let sampleRate = buffer.format.sampleRate
            let rms = Self.normalizedRMS(samples.suffix(Self.waveformAnalysisSampleCount))
            Task { @MainActor [weak recorder] in
                guard let recorder, recorder.isRecording else { return }
                recorder.appendLocalWaveformLevel(rms)
            }
            handler?(samples, sampleRate)
        }
    }

    nonisolated static func makeAACRecordingFile(
        at url: URL,
        sourceFormat: AVAudioFormat
    ) throws -> AVAudioFile {
        let fileSettings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: sourceFormat.sampleRate,
            AVNumberOfChannelsKey: Int(sourceFormat.channelCount),
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
        ]
        return try AVAudioFile(
            forWriting: url,
            settings: fileSettings,
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
    }

    nonisolated private static func monoSamples(from buffer: AVAudioPCMBuffer) -> [Float]? {
        // The tap can still receive a hardware layout rejected by the writer.
        // Interleaved PCM exposes one pointer for all channels; indexing it as
        // planar stereo would read beyond the channel-pointer array.
        guard buffer.format.commonFormat == .pcmFormatFloat32,
              !buffer.format.isInterleaved,
              let channels = buffer.floatChannelData else { return nil }
        let frameCount = Int(buffer.frameLength)
        let channelCount = Int(buffer.format.channelCount)
        guard frameCount > 0, channelCount > 0 else { return nil }
        if channelCount == 1 {
            return Array(UnsafeBufferPointer(start: channels[0], count: frameCount))
        }
        var samples = Array(repeating: Float.zero, count: frameCount)
        let scale = Float(1) / Float(channelCount)
        for channel in 0..<channelCount {
            let source = channels[channel]
            for frame in 0..<frameCount {
                samples[frame] += source[frame] * scale
            }
        }
        return samples
    }

    nonisolated private static func normalizedRMS(_ samples: ArraySlice<Float>) -> Double {
        guard !samples.isEmpty else { return 0 }
        let meanSquare = samples.reduce(0.0) { partial, sample in
            let finiteSample = sample.isFinite ? Double(sample) : 0
            return partial + finiteSample * finiteSample
        } / Double(samples.count)
        guard meanSquare > 0 else { return 0 }
        let averagePower = Float(20 * log10(sqrt(meanSquare)))
        return normalizedWaveformLevel(forAveragePower: averagePower)
    }

    @discardableResult
    private func stopPCMInputTap() -> Bool {
        if let audioEngine {
            audioEngine.inputNode.removeTap(onBus: 0)
            audioEngine.stop()
            self.audioEngine = nil
        }
        let writerSucceeded = recordingWriter?.finish() ?? true
        recordingWriter = nil
        return writerSucceeded
    }

    private func stopTimersAndWaveform() {
        durationTask?.cancel()
        durationTask = nil
        resetWaveform()
    }

    #if DEBUG
    private var isUITestSimulatedRecording: Bool {
        ComposerDictationCapture.isFixture
            || ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-simulated-recording")
            || ProcessInfo.processInfo.arguments.contains("--ui-test-simulated-recording")
            || isUITestGuestLocalRecording
            || isUITestFailedOutput
    }

    private var isUITestGuestLocalRecording: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-guest-local-recording")
    }

    private var isUITestFailedOutput: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-recording-output-failure")
    }

    static func writeUITestRecording(to url: URL) -> Bool {
        try? FileManager.default.removeItem(at: url)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4_410),
              let samples = buffer.floatChannelData?[0],
              let writer = try? AudioRecordingFileWriter(url: url, sourceFormat: format) else { return false }
        buffer.frameLength = 4_410
        for index in 0..<Int(buffer.frameLength) {
            samples[index] = sin(Float(index) * 2 * .pi * 440 / 44_100) * 0.15
        }
        return writer.enqueue(buffer) && writer.finish()
    }
    #endif
}

enum RecordingLiveTranscriptViewportMetrics {
    // RecordAudio.svelte: 16px paragraph text at 1.3 line-height.
    static let lineHeight: CGFloat = 16 * 1.3

    static func normalizedTranscript(_ transcript: String?) -> String? {
        let normalized = transcript?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return normalized.isEmpty ? nil : normalized
    }

    static func bottomOffset(contentHeight: CGFloat, viewportHeight: CGFloat) -> CGFloat {
        max(0, contentHeight - viewportHeight)
    }
}

private struct RecordingLiveTranscriptContentHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

private struct RecordingLiveTranscriptViewportHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

private struct RecordingLiveTranscriptViewport: View {
    let transcript: String

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var contentHeight: CGFloat = 0
    @State private var viewportHeight: CGFloat = 0

    var body: some View {
        Text(verbatim: transcript)
            .lineLimit(1)
            .hidden()
            .accessibilityHidden(true)
            .frame(height: RecordingLiveTranscriptViewportMetrics.lineHeight)
            .background {
                GeometryReader { proxy in
                    Color.clear.preference(
                        key: RecordingLiveTranscriptViewportHeightKey.self,
                        value: proxy.size.height
                    )
                }
            }
            .overlay(alignment: .top) {
                Text(verbatim: transcript)
                    .fixedSize(horizontal: false, vertical: true)
                    .background {
                        GeometryReader { proxy in
                            Color.clear.preference(
                                key: RecordingLiveTranscriptContentHeightKey.self,
                                value: proxy.size.height
                            )
                        }
                    }
                    .offset(y: -RecordingLiveTranscriptViewportMetrics.bottomOffset(
                        contentHeight: contentHeight,
                        viewportHeight: viewportHeight
                    ))
                    .animation(
                        reduceMotion ? nil : .timingCurve(0.22, 1, 0.36, 1, duration: 0.22),
                        value: contentHeight
                    )
            }
            .clipped()
            .onPreferenceChange(RecordingLiveTranscriptContentHeightKey.self) { contentHeight = $0 }
            .onPreferenceChange(RecordingLiveTranscriptViewportHeightKey.self) { viewportHeight = $0 }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(transcript)
    }
}

/// Composer dictation keeps its temporary capture local. The separate
/// explicit audio-recording route can still attach a playable capture.
enum ComposerDictationCapture {
    static var isFixture: Bool {
        #if DEBUG && targetEnvironment(simulator)
        ProcessInfo.processInfo.arguments.contains("--ui-test-composer-dictation")
        #else
        false
        #endif
    }

    static let fixturePartial = "simulator dictation"
    static let fixtureFinal = "Simulator dictation is editable."

    @MainActor
    static func finish(url: URL, realtime: AudioRecordingRealtimeSession?, editor: NativeComposerSession,
                       isCurrent: @escaping @MainActor () -> Bool,
                       onCompletion: @escaping @MainActor (_ inserted: Bool, _ readyToSend: Bool) -> Void) -> Task<Void, Never> {
        let revision = editor.revision
        removeCapture(url)
        realtime?.finish()
        return Task { @MainActor in
            let result = await realtime?.awaitResult()
            guard !Task.isCancelled else {
                await realtime?.cancel()
                return
            }
            guard isCurrent() else {
                editor.cancelDictation()
                await realtime?.cancel()
                return
            }
            let final = isFixture ? fixtureFinal : result?.transcript
            let readyToSend = editor.revision == revision && final?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                && realtime?.failure == nil
            let inserted = editor.finishDictation(final)
            if !inserted {
                ToastManager.shared.show(AppStrings.localized("common.try_again"), type: .error)
            }
            onCompletion(inserted, inserted && readyToSend)
        }
    }

    static func removeCapture(_ url: URL) {
        do { try FileManager.default.removeItem(at: url) }
        catch { NativeDiagnostics.failure("dictation_file_cleanup_failed", category: "apple_composer", level: .warning, error: error) }
    }
}

struct ComposerRecordingOverlay: View {
    static let recordingPanelHeight: CGFloat = 220
    /// RecordAudio.svelte `.record-overlay.compact` min-height (composer recording bar).
    static let compactPanelHeight: CGFloat = 48
    private static let compactButtonSize: CGFloat = 40
    private static let compactWaveformHeight: CGFloat = 20
    private static let compactWaveformBarSpacing: CGFloat = 1
    private static let compactStopIconSize: CGFloat = 16
    private static let minimumTouchTargetSize: CGFloat = 44
    private static let waveformTrackHeight: CGFloat = 64
    private static let waveformBarSpacing: CGFloat = 2
    private static let waveformBarMaximumWidth: CGFloat = 3
    private static let waveformBarMinimumHeight: CGFloat = 2

    @ObservedObject var recorder: VoiceRecorder
    let dragOffsetX: CGFloat
    var startedFromKeyboard = false
    var liveTranscript: String? = nil
    var isRealtimeConnecting = false
    /// Slim single-row bar used by the chat and welcome composers (web `compact={true}`).
    var compact = false
    let onStop: (URL) -> Void
    var onSend: ((URL) -> Void)? = nil
    let onCancel: () -> Void
    var onFailure: () -> Void = {}

    var body: some View {
        Group {
            if compact {
                compactLayout
            } else {
                fullLayout
            }
        }
        .background(LinearGradient.recordingOverlay)
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .overlay(alignment: .topLeading) {
            Button(action: onCancel) {
                Color.clear.frame(width: 1, height: 1)
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.cancelAction)
            .accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("record-overlay")
    }

    private func finishRecording(send: Bool = false) {
        if let url = recorder.stopRecording() {
            if send, let onSend { onSend(url) }
            else { onStop(url) }
        } else {
            onFailure()
        }
    }

    /// Web `.record-overlay.compact`: [cancel 40] [transcript or waveform] [finish 40].
    private var compactLayout: some View {
        HStack(spacing: .spacing2) {
            HStack(spacing: .spacing2) {
                Button(action: onCancel) {
                    Icon("close", size: 20)
                        .foregroundStyle(Color.fontButton)
                        .frame(width: Self.compactButtonSize, height: Self.compactButtonSize)
                }
                .buttonStyle(.plain)
                .frame(minWidth: Self.minimumTouchTargetSize, minHeight: Self.minimumTouchTargetSize)
                .contentShape(Rectangle())
                .accessibilityLabel(AppStrings.cancelRecording)
                .accessibilityIdentifier("record-cancel-button")
            }
            .frame(width: Self.compactButtonSize, alignment: .leading)

            compactCenter
                .frame(maxWidth: .infinity)

            HStack(spacing: .spacing2) {
                Button(action: { finishRecording() }) {
                    RoundedRectangle(cornerRadius: .radius1)
                        .fill(Color.fontButton)
                        .frame(width: Self.compactStopIconSize, height: Self.compactStopIconSize)
                        .frame(width: Self.compactButtonSize, height: Self.compactButtonSize)
                        .background(Color.fontButton.opacity(0.18))
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.defaultAction)
                .frame(minWidth: Self.minimumTouchTargetSize, minHeight: Self.minimumTouchTargetSize)
                .contentShape(Rectangle())
                .help(Text(startedFromKeyboard ? AppStrings.pressEnterToFinishRecording : AppStrings.finishRecording))
                .accessibilityLabel(AppStrings.finishRecording)
                .accessibilityIdentifier("record-finish-button")
                if onSend != nil {
                    Button { finishRecording(send: true) } label: {
                        Icon("arrow-up", size: 20)
                            .foregroundStyle(Color.fontButton)
                            .frame(width: Self.compactButtonSize, height: Self.compactButtonSize)
                            .background(Color.buttonPrimary, in: Circle())
                            .frame(width: Self.minimumTouchTargetSize, height: Self.minimumTouchTargetSize)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(AppStrings.send)
                    .accessibilityIdentifier("record-send-button")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("record-action-buttons")
        }
        .padding(.horizontal, .spacing4)
        .frame(maxWidth: .infinity)
        .frame(height: Self.compactPanelHeight)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("record-controls")
    }

    @ViewBuilder
    private var compactCenter: some View {
        if recorder.error != nil || normalizedLiveTranscript != nil {
            recordingHeading
                .font(.omP.weight(.bold))
                .foregroundStyle(Color.white)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("release-text")
        } else {
            compactWaveform
        }
    }

    private var compactWaveform: some View {
        GeometryReader { proxy in
            let totalSpacing = Self.compactWaveformBarSpacing * CGFloat(VoiceRecorder.waveformSampleCount - 1)
            let availableBarWidth = (proxy.size.width - totalSpacing) / CGFloat(VoiceRecorder.waveformSampleCount)
            let barWidth = min(Self.waveformBarMaximumWidth, max(1, availableBarWidth))

            HStack(spacing: Self.compactWaveformBarSpacing) {
                ForEach(Array(recorder.waveformSamples.enumerated()), id: \.offset) { _, level in
                    Capsule()
                        .fill(Color.white)
                        .frame(
                            width: barWidth,
                            height: max(
                                Self.waveformBarMinimumHeight,
                                Self.compactWaveformHeight * max(VoiceRecorder.waveformMinimumVisibleLevel, level)
                            )
                        )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(height: Self.compactWaveformHeight)
        // Web mask: transparent to opaque over spacing-4 at the left edge.
        .mask(
            HStack(spacing: 0) {
                LinearGradient(colors: [Color.clear, Color.black], startPoint: .leading, endPoint: .trailing)
                    .frame(width: .spacing4)
                Color.black
            }
        )
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var fullLayout: some View {
        VStack(spacing: 0) {
            VStack(spacing: .spacing4) {
                VStack(spacing: .spacing1) {
                    recordingHeading
                        .font(.omP.weight(.bold))
                        .foregroundStyle(Color.white)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 560)
                        .accessibilityIdentifier("release-text")

                    Text(AppStrings.recordingShortcuts)
                        .font(.omXs.weight(.medium))
                        .foregroundStyle(Color.white.opacity(0.72))
                        .multilineTextAlignment(.center)
                        .accessibilityIdentifier("record-shortcuts")
                }

                recordingWaveform

                if isRealtimeConnecting && normalizedLiveTranscript == nil {
                    Text("•••")
                        .font(.omXs.weight(.bold))
                        .foregroundStyle(Color.white.opacity(0.72))
                        .accessibilityLabel(AppStrings.recordingActive)
                        .accessibilityIdentifier("recording-realtime-connecting")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            HStack(spacing: .spacing4) {
                Text(formatDuration(recorder.duration))
                    .font(.omSmall.weight(.bold))
                    .foregroundStyle(Color.white)
                    .monospacedDigit()
                    // Web min-width includes the timer's horizontal padding.
                    .padding(.horizontal, (CGFloat.spacing6 + .spacing8) / 2)
                    .padding(.vertical, .spacing3)
                    .frame(minWidth: 60)
                    .background(Color.recordingTimer)
                    .clipShape(RoundedRectangle(cornerRadius: .radius8))
                    .accessibilityIdentifier("timer-pill")

                // RecordAudio.svelte switches the action separation to spacing-2 at compact widths.
                HStack(spacing: .spacing2) {
                    Button(action: onCancel) {
                        Text(AppStrings.cancelRecording)
                            .font(.omSmall.weight(.bold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, .spacing6)
                            .padding(.vertical, .spacing4)
                            .frame(minHeight: 41)
                            .background(Color.white.opacity(0.18))
                            .clipShape(RoundedRectangle(cornerRadius: .radius8))
                    }
                    .buttonStyle(.plain)
                    .frame(minHeight: Self.minimumTouchTargetSize)
                    .contentShape(Rectangle())
                    .accessibilityLabel(AppStrings.cancelRecording)
                    .accessibilityIdentifier("record-cancel-button")

                    Button {
                        if let url = recorder.stopRecording() {
                            onStop(url)
                        } else {
                            onFailure()
                        }
                    } label: {
                        Text(AppStrings.finishRecording)
                            .font(.omSmall.weight(.bold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, .spacing6)
                            .padding(.vertical, .spacing4)
                            .frame(minHeight: 41)
                            .background(Color.buttonPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: .radius8))
                    }
                    .buttonStyle(.plain)
                    .frame(minHeight: Self.minimumTouchTargetSize)
                    .contentShape(Rectangle())
                    .help(Text(startedFromKeyboard ? AppStrings.pressEnterToFinishRecording : AppStrings.finishRecording))
                    .accessibilityLabel(AppStrings.finishRecording)
                    .accessibilityIdentifier("record-finish-button")
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("record-action-buttons")
            }
            .frame(minHeight: Self.minimumTouchTargetSize)
            .contentShape(Rectangle())
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("record-controls")
        }
        .padding(.top, .spacing10)
        .padding(.horizontal, .spacing10)
        // RecordAudio.svelte uses an 18px bottom inset, between spacing8 and spacing10.
        .padding(.bottom, (CGFloat.spacing8 + .spacing10) / 2)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .frame(height: Self.recordingPanelHeight)
    }

    private var recordingWaveform: some View {
        GeometryReader { proxy in
            let totalSpacing = Self.waveformBarSpacing * CGFloat(VoiceRecorder.waveformSampleCount - 1)
            let availableBarWidth = (proxy.size.width - totalSpacing) / CGFloat(VoiceRecorder.waveformSampleCount)
            let barWidth = min(Self.waveformBarMaximumWidth, max(1, availableBarWidth))

            HStack(spacing: Self.waveformBarSpacing) {
                ForEach(Array(recorder.waveformSamples.enumerated()), id: \.offset) { _, level in
                    Capsule()
                        .fill(Color.white)
                        .frame(
                            width: barWidth,
                            height: max(
                                Self.waveformBarMinimumHeight,
                                Self.waveformTrackHeight * max(VoiceRecorder.waveformMinimumVisibleLevel, level)
                            )
                        )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(maxWidth: 480)
        .frame(height: Self.waveformTrackHeight)
        .padding(.horizontal, .spacing2)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func formatDuration(_ seconds: TimeInterval) -> String {
        let mins = Int(seconds) / 60
        let secs = Int(seconds) % 60
        return String(format: "%02d:%02d", mins, secs)
    }

    private var normalizedLiveTranscript: String? {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-test-recording-multiline-transcript") {
            return "Earlier transcript line\nNewest transcript line"
        }
        #endif
        return RecordingLiveTranscriptViewportMetrics.normalizedTranscript(liveTranscript)
    }

    @ViewBuilder
    private var recordingHeading: some View {
        if let error = recorder.error {
            Text(error)
                .lineLimit(1)
        } else if let transcript = normalizedLiveTranscript {
            RecordingLiveTranscriptViewport(transcript: transcript)
        } else {
            Text(AppStrings.recordingActive)
                .lineLimit(1)
        }
    }
}
