// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.audio.single-owner, video-call.audio.spoken-rich-response, video-call.chat.transcripts
// Specification: specifications/features/assistant-response-speech/specification.yml
// Assertions: assistant-speech.surface.semantic-parity
import AVFoundation

// Web: assistantSpeechQueue.ts (1.25x playback with preserved pitch).
// Provider bytes stay in memory. AVAudioUnitTimePitch preserves the curated voice
// while changing tempo; the app's scoped runtime owns lifecycle cancellation.
@MainActor
final class AssistantSpeechAudioPlayer {
    // Building an AVAudioEngine and its units does synchronous XPC to the audio
    // component registrar (1.8 s on a first launch in CI). The player is created
    // when an account scope activates, so the graph waits for the first playback.
    private final class Graph {
        let engine = AVAudioEngine()
        let node = AVAudioPlayerNode()
        let tempo = AVAudioUnitTimePitch()
        var configured = false
    }
    private var graph: Graph?
    private var pendingCue: AVAudioPlayer?
    private var generation = UUID()
    var onApproachingEnd: (@MainActor () -> Void)?
    private var prefetchTask: Task<Void, Never>?
    var onInterrupted: (@MainActor () -> Void)?
    private var interruptionObserver: NSObjectProtocol?
    init() {
        #if os(iOS)
        interruptionObserver = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification,
            object: nil, queue: .main) { [weak self] notification in
                let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                if type == AVAudioSession.InterruptionType.began.rawValue {
                    Task { @MainActor [weak self] in self?.onInterrupted?() }
                }
            }
        #endif
    }
    private var completion: CheckedContinuation<Void, Error>?
    var positionMilliseconds: Int {
        guard let node = graph?.node, let render = node.lastRenderTime,
              let time = node.playerTime(forNodeTime: render), time.sampleRate > 0 else { return 0 }
        let milliseconds = Double(time.sampleTime) / time.sampleRate * 1_000
        return milliseconds.isFinite ? Int(min(3_600_000, max(0, milliseconds))) : 0
    }
    func play(_ data: Data, preserveCaptureSession: Bool = false) async throws {
        try Task.checkCancellation()
        stop()
        let token = generation
        #if os(iOS)
        if !preserveCaptureSession {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
            try AVAudioSession.sharedInstance().setActive(true)
        }
        #endif
        let buffer = try AssistantSpeechWaveform.buffer(data)
        let graph = graph ?? Graph()
        self.graph = graph
        let engine = graph.engine, node = graph.node
        if !graph.configured {
            engine.attach(node); engine.attach(graph.tempo)
            engine.connect(node, to: graph.tempo, format: buffer.format)
            engine.connect(graph.tempo, to: engine.mainMixerNode, format: nil)
            graph.tempo.rate = 1.25; graph.tempo.pitch = 0
            graph.configured = true
        }
        try engine.start()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                completion = continuation
                guard !Task.isCancelled else { finish(CancellationError()); return }
                node.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack,
                                    completionHandler: NativeAudioCallbacks.playedBack { [weak self] in
                    guard let self, self.generation == token else { return }
                    self.finish()
                })
                node.play()
                prefetchTask = Task { [weak self] in
                    guard let self else { return }
                    while !Task.isCancelled, generation == token, completion != nil {
                        try? await Task.sleep(nanoseconds: 250_000_000)
                        guard !Task.isCancelled, node.isPlaying, let render = node.lastRenderTime,
                              let time = node.playerTime(forNodeTime: render) else { continue }
                        let remaining = (Double(buffer.frameLength) / buffer.format.sampleRate - Double(time.sampleTime) / time.sampleRate) / 1.25
                        if remaining <= 6 { onApproachingEnd?(); return }
                    }
                }
            }
        } onCancel: { Task { @MainActor [weak self] in if self?.generation == token { self?.stop() } } }
    }
    func startPendingCue() {
        guard pendingCue == nil,
              let url = Bundle.main.url(forResource: "assistant-speech-pending", withExtension: "wav"),
              let cue = try? AVAudioPlayer(contentsOf: url) else { return }
        cue.numberOfLoops = -1
        pendingCue = cue
        cue.play()
    }
    func stopPendingCue() { pendingCue?.stop(); pendingCue = nil }
    func pause() { graph?.node.pause() }
    func resume() {
        guard completion != nil, let graph else { return }
        do { if !graph.engine.isRunning { try graph.engine.start() }; graph.node.play() }
        catch { finish(error) }
    }
    func stop() { prefetchTask?.cancel(); prefetchTask = nil; stopPendingCue(); generation = UUID(); graph?.node.stop(); graph?.engine.stop(); finish(CancellationError()) }
    private func finish(_ error: Error? = nil) {
        prefetchTask?.cancel(); prefetchTask = nil
        let pending = completion; completion = nil
        if let error { pending?.resume(throwing: error) } else { pending?.resume() }
    }
}
