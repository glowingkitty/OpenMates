// Web source: frontend/packages/ui/src/services/assistantSpeechStream.ts (MediaSource
// append of transient MP3 chunks) and assistantSpeechQueue.ts (1.25x playback with
// preserved pitch, source-time position for word progress).
// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.audio.spoken-rich-response, video-call.audio.single-owner,
// video-call.audio.background-resume
//
// Gapless live-call speech output on the call's own AVAudioEngine: MP3 bytes are
// parsed with AudioFileStream, decoded with AVAudioConverter and scheduled back to
// back on one AVAudioPlayerNode. Audio stays in memory and is dropped on stop.

#if !os(watchOS)
import AudioToolbox
import AVFoundation
import Foundation

/// Incremental MP3 to PCM decoder. Not thread-safe; one owner calls it serially.
/// AudioFileStream invokes its callbacks synchronously inside `append`.
final class NativeVoiceCallMP3StreamDecoder {
    enum Failure: Error { case open, parse, format, convert }
    private let target: AVAudioFormat
    private var stream: AudioFileStreamID?
    private var sourceFormat: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var decoded: [AVAudioPCMBuffer] = []
    private var failure: Failure?

    init(target: AVAudioFormat) throws {
        self.target = target
        var opened: AudioFileStreamID?
        let client = Unmanaged.passUnretained(self).toOpaque()
        let status = AudioFileStreamOpen(client, { client, stream, property, _ in
            guard let owner = NativeVoiceCallMP3StreamDecoder.owner(client) else { return }
            owner.property(stream, property)
        }, { client, byteCount, packetCount, data, descriptions in
            guard let owner = NativeVoiceCallMP3StreamDecoder.owner(client) else { return }
            owner.packets(byteCount: byteCount, packetCount: packetCount, data: data, descriptions: descriptions)
        }, kAudioFileMP3Type, &opened)
        guard status == noErr, let opened else { throw Failure.open }
        stream = opened
    }

    deinit { if let stream { AudioFileStreamClose(stream) } }

    private static func owner(_ client: UnsafeMutableRawPointer?) -> NativeVoiceCallMP3StreamDecoder? {
        guard let client else { return nil }
        return Unmanaged<NativeVoiceCallMP3StreamDecoder>.fromOpaque(client).takeUnretainedValue()
    }

    /// Returns PCM decoded so far; the decoder keeps codec state across calls.
    func append(_ bytes: Data) throws -> [AVAudioPCMBuffer] {
        guard let stream, failure == nil, !bytes.isEmpty else { throw failure ?? Failure.parse }
        let status: OSStatus = bytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return OSStatus(kAudioFileStreamError_UnspecifiedError) }
            return AudioFileStreamParseBytes(stream, UInt32(raw.count), base, [])
        }
        guard status == noErr else { throw Failure.parse }
        if let failure { throw failure }
        defer { decoded = [] }
        return decoded
    }

    /// Flushes the codec tail at end of stream.
    func finish() throws -> [AVAudioPCMBuffer] {
        guard failure == nil else { throw failure ?? Failure.convert }
        guard let converter else { return [] }
        drain(converter, input: nil)
        if let failure { throw failure }
        defer { decoded = [] }
        return decoded
    }

    private func property(_ stream: AudioFileStreamID, _ property: AudioFileStreamPropertyID) {
        guard property == kAudioFileStreamProperty_ReadyToProducePackets, converter == nil else { return }
        var description = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard AudioFileStreamGetProperty(stream, kAudioFileStreamProperty_DataFormat, &size, &description) == noErr,
              let format = AVAudioFormat(streamDescription: &description),
              let converter = AVAudioConverter(from: format, to: target) else { failure = .format; return }
        sourceFormat = format
        self.converter = converter
    }

    private func packets(byteCount: UInt32, packetCount: UInt32, data: UnsafeRawPointer?,
                         descriptions: UnsafeMutablePointer<AudioStreamPacketDescription>?) {
        guard failure == nil, byteCount > 0, packetCount > 0 else { return }
        // MP3 is variable-size per packet: AudioFileStream always describes packets.
        guard let format = sourceFormat, let converter, let data, let descriptions else { failure = .format; return }
        var largest: UInt32 = 1
        for index in 0..<Int(packetCount) { largest = max(largest, descriptions[index].mDataByteSize) }
        let compressed = AVAudioCompressedBuffer(format: format, packetCapacity: AVAudioPacketCount(packetCount),
                                                 maximumPacketSize: Int(largest))
        guard Int(byteCount) <= Int(packetCount) * Int(largest), let target = compressed.packetDescriptions else {
            failure = .parse; return
        }
        compressed.data.copyMemory(from: data, byteCount: Int(byteCount))
        compressed.byteLength = byteCount
        compressed.packetCount = AVAudioPacketCount(packetCount)
        for index in 0..<Int(packetCount) { target[index] = descriptions[index] }
        drain(converter, input: compressed)
    }

    /// One compressed buffer in, as many PCM buffers out as the codec yields.
    private func drain(_ converter: AVAudioConverter, input: AVAudioCompressedBuffer?) {
        let packets = Double(input?.packetCount ?? 4)
        let framesPerPacket = Double(max(1, sourceFormat?.streamDescription.pointee.mFramesPerPacket ?? 1_152))
        let ratio = target.sampleRate / max(1, sourceFormat?.sampleRate ?? target.sampleRate)
        let capacity = AVAudioFrameCount(packets * framesPerPacket * ratio) + 4_096
        var supplied = false
        for _ in 0..<64 {
            guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { failure = .convert; return }
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { _, state in
                guard let input else { state.pointee = .endOfStream; return nil }
                if supplied { state.pointee = .noDataNow; return nil }
                supplied = true; state.pointee = .haveData; return input
            }
            guard status != .error, error == nil else { failure = .convert; return }
            if output.frameLength > 0 { decoded.append(output) }
            guard status == .haveData else { return }
        }
    }
}

/// The call engine's speech output. Opened per stream; one stream plays at a time.
@MainActor
final class NativeVoiceCallSpeechEngineOutput: NativeVoiceCallSpeechSink {
    private let node = AVAudioPlayerNode()
    private let tempo = AVAudioUnitTimePitch()
    private let format: AVAudioFormat?
    private let pcmInputFormat = AVAudioFormat(
        commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false
    )
    private weak var engine: AVAudioEngine?
    private var decoder: NativeVoiceCallMP3StreamDecoder?
    private var pcmConverter: AVAudioConverter?
    private var events: (@MainActor (NativeVoiceCallSpeechSinkEvent) -> Void)?
    private var generation = UUID()
    private var started = false
    private var finished = false
    private var outstanding = 0
    private var scheduledFrames: AVAudioFramePosition = 0
    private var scheduledEnd: AVAudioFramePosition = 0
    private var starvedFrames: AVAudioFramePosition = 0
    #if DEBUG && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
    private var proofBufferScheduled = false
    #endif

    init() {
        format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 44_100, channels: 1, interleaved: false)
        tempo.rate = 1.25; tempo.pitch = 0
    }

    /// Attach before the engine starts; connecting a running graph is avoided.
    func attach(to engine: AVAudioEngine) {
        guard self.engine !== engine, let format else { return }
        engine.attach(node); engine.attach(tempo)
        engine.connect(node, to: tempo, format: format)
        engine.connect(tempo, to: engine.mainMixerNode, format: format)
        self.engine = engine
    }

    func open(_ events: @escaping @MainActor (NativeVoiceCallSpeechSinkEvent) -> Void) throws {
        stop()
        guard let format, let engine, engine.isRunning else { throw NativeVoiceCallError.audioUnavailable }
        decoder = try NativeVoiceCallMP3StreamDecoder(target: format)
        self.events = events
    }

    func openPCM(_ events: @escaping @MainActor (NativeVoiceCallSpeechSinkEvent) -> Void) throws {
        stop()
        guard let format, let pcmInputFormat, engine?.isRunning == true,
              let converter = AVAudioConverter(from: pcmInputFormat, to: format)
        else { throw NativeVoiceCallError.audioUnavailable }
        converter.primeMethod = .none
        pcmConverter = converter
        self.events = events
    }

    func append(_ audio: Data) throws {
        #if DEBUG && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
        if !audio.isEmpty { NativeVoiceCallSimulatorProbe.audioArrived() }
        #endif
        if let pcmConverter, let pcmInputFormat {
            let samples = try NativeVoiceCallPCM.decode(audio)
            let count = AVAudioFrameCount(samples.count)
            guard count > 0, let input = AVAudioPCMBuffer(pcmFormat: pcmInputFormat, frameCapacity: count),
                  let channel = input.floatChannelData?[0] else { throw NativeVoiceCallError.audioUnavailable }
            input.frameLength = count
            samples.withUnsafeBufferPointer { source in
                if let base = source.baseAddress { channel.update(from: base, count: samples.count) }
            }
            try convertPCM(pcmConverter, input: input)
        } else if let decoder {
            for buffer in try decoder.append(audio) { try schedule(buffer) }
        } else {
            throw NativeVoiceCallError.audioUnavailable
        }
    }

    func finish() throws {
        if let pcmConverter { try convertPCM(pcmConverter, input: nil) }
        else if let decoder { for buffer in try decoder.finish() { try schedule(buffer) } }
        else { throw NativeVoiceCallError.audioUnavailable }
        finished = true
        if outstanding == 0 { complete() }
    }

    func stop() {
        generation = UUID()
        events = nil; decoder = nil; pcmConverter = nil
        started = false; finished = false; outstanding = 0
        #if DEBUG && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
        proofBufferScheduled = false
        #endif
        scheduledFrames = 0; scheduledEnd = 0; starvedFrames = 0
        if engine != nil { node.stop() }
    }

    /// A system interruption stops the engine and this node; once the engine
    /// runs again the speech already scheduled continues from where it was.
    func resumeAfterInterruption() {
        guard started, engine?.isRunning == true else { return }
        node.play()
    }

    var sourcePositionMilliseconds: Int {
        guard started, let render = node.lastRenderTime,
              let time = node.playerTime(forNodeTime: render), time.sampleRate > 0 else { return 0 }
        let frames = min(max(0, time.sampleTime - starvedFrames), scheduledFrames)
        let milliseconds = Double(frames) / time.sampleRate * 1_000
        return milliseconds.isFinite ? Int(min(3_600_000, max(0, milliseconds))) : 0
    }

    private func convertPCM(_ converter: AVAudioConverter, input: AVAudioPCMBuffer?) throws {
        guard let format, let pcmInputFormat else { throw NativeVoiceCallError.audioUnavailable }
        let ratio = format.sampleRate / pcmInputFormat.sampleRate
        let capacity = AVAudioFrameCount(ceil(Double(input?.frameLength ?? 0) * ratio)) + 256
        var supplied = false
        while true {
            guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity)
            else { throw NativeVoiceCallError.audioUnavailable }
            var error: NSError?
            let state = converter.convert(to: output, error: &error) { _, flag in
                guard let input else { flag.pointee = .endOfStream; return nil }
                guard !supplied else { flag.pointee = .noDataNow; return nil }
                supplied = true
                flag.pointee = .haveData
                return input
            }
            guard error == nil, state != .error else { throw NativeVoiceCallError.audioUnavailable }
            if output.frameLength > 0 { try schedule(output) }
            if state != .haveData || output.frameLength == 0 { return }
        }
    }

    private func schedule(_ buffer: AVAudioPCMBuffer) throws {
        guard let engine, engine.isRunning else { throw NativeVoiceCallError.audioUnavailable }
        let frames = AVAudioFramePosition(buffer.frameLength)
        guard frames > 0 else { return }
        if started, let render = node.lastRenderTime, let time = node.playerTime(forNodeTime: render),
           time.sampleTime > scheduledEnd {
            // Network starvation: the node timeline advanced over silence.
            starvedFrames += time.sampleTime - scheduledEnd
            scheduledEnd = time.sampleTime
        }
        scheduledEnd += frames; scheduledFrames += frames; outstanding += 1
        let token = generation
        #if DEBUG && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
        let isFirstAudibleProofBuffer = !proofBufferScheduled && NativeVoiceCallSimulatorProbe.isAudible(buffer)
        if isFirstAudibleProofBuffer { proofBufferScheduled = true }
        #endif
        node.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack,
                            completionHandler: NativeAudioCallbacks.playedBack { [weak self] in
            guard let self, self.generation == token else { return }
            #if DEBUG && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
            if isFirstAudibleProofBuffer { NativeVoiceCallSimulatorProbe.audioPlayed() }
            #endif
            self.outstanding = max(0, self.outstanding - 1)
            if self.finished, self.outstanding == 0 { self.complete() }
        })
        if !started {
            started = true
            node.play()
            events?(.started)
        }
    }

    private func complete() {
        let events = events
        self.events = nil
        #if DEBUG && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
        if events != nil { NativeVoiceCallSimulatorProbe.audioCompleted() }
        #endif
        events?(.drained)
    }
}

#if DEBUG && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
/// Timing probe for an explicit, signed-in XCUITest on the isolated backend.
/// Only a played, non-silent assistant PCM buffer counts. System cues use a
/// different player and cannot satisfy the probe.
enum NativeVoiceCallSimulatorProbe {
    static var fixtureRequested: Bool {
        let environment = ProcessInfo.processInfo.environment
        return environment["OPENMATES_SERVER_DOMAIN"]?.hasSuffix(".e2b.app") == true
            && environment["OPENMATES_TEST_VOICE_PCM_CHUNKS"] != nil
    }

    static var fixture: Data? {
        guard fixtureRequested else { return nil }
        let environment = ProcessInfo.processInfo.environment
        guard let count = environment["OPENMATES_TEST_VOICE_PCM_CHUNKS"].flatMap(Int.init),
              (1...27).contains(count) else { return nil }
        var encoded = ""
        for index in 0..<count {
            guard let chunk = environment["OPENMATES_TEST_VOICE_PCM_\(index)"],
                  (1...4_096).contains(chunk.utf8.count) else { return nil }
            encoded += chunk
        }
        guard let pcm = Data(base64Encoded: encoded), !pcm.isEmpty, pcm.count <= 80_000,
              pcm.count.isMultiple(of: 2) else { return nil }
        return pcm
    }

    @MainActor private static var speechEnd: ContinuousClock.Instant?
    @MainActor private static var firstBufferPlayed = false
    @MainActor private static var firstAudioArrived = false

    static func send(_ pcm: Data, append: @Sendable (Data) async -> Bool) async {
        let clock = ContinuousClock()
        NativeDiagnostics.event("isolated_voice_input_started", category: "voice_call", counts: ["bytes": pcm.count])
        do {
            try await clock.sleep(for: .milliseconds(1200))
            let start = clock.now
            // Send real-time 20 ms frames, including silence for endpointing.
            let samplesPerFrame = 320
            let bytesPerFrame = samplesPerFrame * 2
            let spokenFrames = (pcm.count + bytesPerFrame - 1) / bytesPerFrame
            let silence = Data(count: bytesPerFrame)
            for frame in 0..<(spokenFrames + 60) {
                let offset = frame * bytesPerFrame
                let scheduled = start.advanced(by: .milliseconds(frame * 20))
                try await clock.sleep(until: scheduled, tolerance: .zero)
                let dispatched = clock.now
                let payload = offset < pcm.count ? pcm.subdata(in: offset..<min(pcm.count, offset + bytesPerFrame)) : silence
                if frame == spokenFrames - 1 {
                    await MainActor.run {
                        let finalFrameMilliseconds = payload.count / 32
                        speechEnd = clock.now.advanced(by: .milliseconds(finalFrameMilliseconds))
                        firstBufferPlayed = false
                        firstAudioArrived = false
                        let endEpochMilliseconds = Int64(Date().timeIntervalSince1970 * 1_000)
                            + Int64(finalFrameMilliseconds)
                        NativeDiagnostics.info("isolated_voice_input_end_epoch_ms=\(endEpochMilliseconds)",
                                               category: "voice_call")
                    }
                }
                let accepted = await append(payload)
                let dispatchDelay = milliseconds(scheduled.duration(to: dispatched))
                let sendDelay = milliseconds(dispatched.duration(to: clock.now))
                if frame < 5 || sendDelay >= 100 || !accepted {
                    NativeDiagnostics.info("isolated_voice_input_frame=\(frame) accepted=\(accepted) " +
                                           "dispatch_ms=\(dispatchDelay) send_ms=\(sendDelay)", category: "voice_call")
                }
                guard accepted else {
                    NativeDiagnostics.event("isolated_voice_input_stopped", category: "voice_call", counts: ["frames": frame])
                    return
                }
            }
        } catch is CancellationError {
            return
        } catch {
            NativeDiagnostics.warning("Isolated voice fixture clock failed", category: "voice_call")
        }
    }

    static func isAudible(_ buffer: AVAudioPCMBuffer) -> Bool {
        guard fixtureRequested,
              let channel = buffer.floatChannelData?[0] else { return false }
        return UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)).contains { abs($0) >= 0.003 }
    }

    @MainActor static func transcriptFinal() {
        guard let milliseconds = playbackMilliseconds() else { return }
        NativeDiagnostics.info("isolated_voice_final_transcript_ms=\(milliseconds)", category: "voice_call")
    }

    @MainActor static func admissionAccepted() {
        guard let milliseconds = playbackMilliseconds() else { return }
        NativeDiagnostics.info("isolated_voice_admission_accepted_ms=\(milliseconds)", category: "voice_call")
    }

    @MainActor static func audioArrived() {
        guard !firstAudioArrived, let milliseconds = playbackMilliseconds() else { return }
        firstAudioArrived = true
        NativeDiagnostics.info("isolated_voice_first_audio_received_ms=\(milliseconds)", category: "voice_call")
    }

    @MainActor static func audioPlayed() {
        guard !firstBufferPlayed, let milliseconds = playbackMilliseconds() else { return }
        firstBufferPlayed = true
        NativeDiagnostics.info("isolated_voice_first_non_silent_buffer_played_ms=\(milliseconds)", category: "voice_call")
    }

    @MainActor static func audioCompleted() {
        guard firstBufferPlayed, let milliseconds = playbackMilliseconds() else { return }
        speechEnd = nil
        firstBufferPlayed = false
        NativeDiagnostics.info("isolated_voice_last_buffer_played_ms=\(milliseconds)", category: "voice_call")
    }

    static func writerTiming(_ frame: Int, contended: Bool, queued: Duration, scope: Duration, socket: Duration) {
        NativeDiagnostics.info("isolated_voice_writer_frame=\(frame) queue_ms=\(milliseconds(queued)) " +
                               "scope_ms=\(milliseconds(scope)) socket_ms=\(milliseconds(socket)) contended=\(contended)",
                               category: "voice_call")
    }

    @MainActor private static func playbackMilliseconds() -> Int64? {
        guard let end = speechEnd else { return nil }
        let duration = end.duration(to: ContinuousClock().now)
        guard duration > .zero else { return nil }
        return milliseconds(duration)
    }

    private static func milliseconds(_ duration: Duration) -> Int64 {
        let elapsed = duration.components
        let attosecondsPerMillisecond: Int64 = 1_000_000_000_000_000
        return elapsed.seconds * 1_000
            + (elapsed.attoseconds + attosecondsPerMillisecond - 1) / attosecondsPerMillisecond
    }
}
#endif
#endif
