// Debug-only probe for the realistic chat-open benchmark (launch argument
// `--ui-test-chat-open-probe`). It records every tap-to-readable sample from
// `ChatOpenTiming`, then watches the transcript for two seconds after the
// first readable frame: any on-screen row that changes height or moves
// (embed preview popping in, late layout) counts as a layout shift. A tiny
// button starts an in-app scroll run over the open transcript that times every
// frame, so XCUITest never queries the app while frames are measured.
// It also records the time from process start to the first window (app start)
// and the app process memory footprint (peak of the samples taken at each open
// and after each scroll run; WebKit's own content process is not included).
// Results are read once through the `chat-open-probe` accessibility label.
// This file is compiled in Debug builds only and is never exposed in production.
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.open.local-first-coherent

#if DEBUG && os(iOS)
import UIKit

@MainActor
final class DevChatOpenProbe: NSObject {
    static let shared = DevChatOpenProbe()

    private struct Open {
        let chatId: String
        let milliseconds: Int
        var shifts = 0
        var maxShift: CGFloat = 0
    }

    private var opens: [Open] = []
    private var scrollRuns: [String] = []
    private var watchLink: CADisplayLink?
    private var watchUntil: TimeInterval = 0
    private var baseline: [ObjectIdentifier: CGRect] = [:]
    private var scrollLink: CADisplayLink?
    private var scrollState: (start: TimeInterval, last: TimeInterval, direction: CGFloat, frames: [Int])?
    private var installed = false
    private var startMilliseconds: Int?
    private var peakMemoryMB = 0

    static var isEnabled: Bool { ProcessInfo.processInfo.arguments.contains("--ui-test-chat-open-probe") }

    /// Installs the probe views on the key window and hooks the open timer.
    func installIfRequested() {
        guard Self.isEnabled, !installed else { return }
        installed = true
        startMilliseconds = Self.millisecondsSinceProcessStart()
        sampleMemory()
        ChatOpenTiming.shared.onSample = { [weak self] sample in self?.record(sample) }
        attachViews()
    }

    // MARK: Results

    var summary: String {
        let openText = opens.map { "\($0.chatId):\($0.milliseconds):\($0.shifts):\(Int($0.maxShift.rounded()))" }
            .joined(separator: ",")
        sampleMemory()
        return "opens=\(openText) scroll=\(scrollRuns.joined(separator: ",")) start=\(startMilliseconds ?? -1)"
            + " mem=\(peakMemoryMB)"
    }

    private func sampleMemory() {
        peakMemoryMB = max(peakMemoryMB, NativePerformanceSignals.memoryFootprintMB() ?? 0)
    }

    /// Wall time since the kernel started this process.
    private static func millisecondsSinceProcessStart() -> Int? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0 else { return nil }
        let started = info.kp_proc.p_un.__p_starttime
        let start = Double(started.tv_sec) + Double(started.tv_usec) / 1_000_000
        return Int(((Date().timeIntervalSince1970 - start) * 1000).rounded())
    }

    private func record(_ sample: ChatOpenTiming.Sample) {
        opens.append(Open(chatId: sample.chatId, milliseconds: sample.milliseconds))
        sampleMemory()
        startShiftWatch()
    }

    // MARK: Layout shift after the first readable frame

    private func startShiftWatch() {
        baseline = visibleRowFrames()
        watchUntil = ProcessInfo.processInfo.systemUptime + 2
        watchLink?.invalidate()
        let link = CADisplayLink(target: self, selector: #selector(watchFrame))
        link.add(to: .main, forMode: .common)
        watchLink = link
    }

    @objc private func watchFrame() {
        guard ProcessInfo.processInfo.systemUptime < watchUntil, !opens.isEmpty else {
            watchLink?.invalidate()
            watchLink = nil
            return
        }
        let frames = visibleRowFrames()
        var worst: CGFloat = 0
        for (id, frame) in frames {
            guard let before = baseline[id] else { continue }
            worst = max(worst, abs(frame.height - before.height), abs(frame.minY - before.minY))
        }
        if worst > 1 {
            opens[opens.count - 1].shifts += 1
            opens[opens.count - 1].maxShift = max(opens[opens.count - 1].maxShift, worst)
        }
        baseline = frames
    }

    /// On-screen transcript cells in window coordinates, keyed by cell identity.
    private func visibleRowFrames() -> [ObjectIdentifier: CGRect] {
        guard let list = transcript(), let window = list.window else { return [:] }
        var frames: [ObjectIdentifier: CGRect] = [:]
        for cell in list.visibleCells where cell.frame.intersects(list.bounds) {
            frames[ObjectIdentifier(cell)] = cell.convert(cell.bounds, to: window)
        }
        return frames
    }

    // MARK: Scroll run

    @objc private func startScrollRun() {
        guard scrollLink == nil, transcript() != nil else { return }
        let now = ProcessInfo.processInfo.systemUptime
        scrollState = (now, now, -1, [])
        let link = CADisplayLink(target: self, selector: #selector(scrollFrame))
        link.add(to: .main, forMode: .common)
        scrollLink = link
    }

    /// Moves the transcript 2,400 pt/s towards older messages for six
    /// seconds, then back, and records each frame's real duration.
    @objc private func scrollFrame(_ link: CADisplayLink) {
        guard var state = scrollState, let list = transcript() else { return finishScrollRun() }
        let now = ProcessInfo.processInfo.systemUptime
        let elapsed = now - state.start
        state.frames.append(Int(((now - state.last) * 1000).rounded()))
        state.last = now
        if elapsed > 6, state.direction < 0 { state.direction = 1 }
        if elapsed > 12 {
            scrollState = state
            return finishScrollRun()
        }
        let insets = list.adjustedContentInset
        let minimum = -insets.top
        let maximum = max(minimum, list.contentSize.height + insets.bottom - list.bounds.height)
        let step = 2_400 * CGFloat(link.targetTimestamp - link.timestamp) * state.direction
        let target = min(max(list.contentOffset.y + step, minimum), maximum)
        list.contentOffset = CGPoint(x: list.contentOffset.x, y: target)
        scrollState = state
    }

    private func finishScrollRun() {
        scrollLink?.invalidate()
        scrollLink = nil
        guard let frames = scrollState?.frames.dropFirst(), !frames.isEmpty else { return }
        let sorted = frames.sorted()
        let p95 = sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))]
        let seconds = Double(frames.reduce(0, +)) / 1000
        let fps = seconds > 0 ? Int((Double(frames.count) / seconds).rounded()) : 0
        scrollRuns.append("frames:\(frames.count)/fps:\(fps)/p95:\(p95)/worst:\(sorted.last ?? 0)"
            + "/over50:\(frames.filter { $0 > 50 }.count)/over100:\(frames.filter { $0 > 100 }.count)")
        scrollState = nil
        sampleMemory()
    }

    // MARK: Views

    private func transcript() -> UICollectionView? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        for window in windows {
            if let view = Self.find(in: window) { return view }
        }
        return nil
    }

    private static func find(in view: UIView) -> UICollectionView? {
        if let list = view as? UICollectionView, list.accessibilityIdentifier == "chat-history-container" {
            return list
        }
        for child in view.subviews {
            if let list = find(in: child) { return list }
        }
        return nil
    }

    private func attachViews() {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard let window = windows.first(where: \.isKeyWindow) ?? windows.first else {
            // The scene may not have a window yet; try again on the next turn.
            installed = false
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.installIfRequested() }
            return
        }
        let label = ProbeLabel(frame: CGRect(x: 0, y: window.bounds.height - 2, width: 2, height: 2))
        label.probe = self
        label.isAccessibilityElement = true
        label.accessibilityIdentifier = "chat-open-probe"
        label.isUserInteractionEnabled = false
        label.autoresizingMask = [.flexibleTopMargin]
        let button = UIButton(type: .custom)
        button.frame = CGRect(x: window.bounds.width - 24, y: window.bounds.height - 24, width: 24, height: 24)
        button.autoresizingMask = [.flexibleTopMargin, .flexibleLeftMargin]
        button.accessibilityIdentifier = "chat-open-probe-scroll"
        button.accessibilityLabel = "Probe scroll run"
        button.addTarget(self, action: #selector(startScrollRun), for: .touchUpInside)
        window.addSubview(label)
        window.addSubview(button)
    }

    private final class ProbeLabel: UILabel {
        weak var probe: DevChatOpenProbe?
        override var accessibilityLabel: String? {
            get { MainActor.assumeIsolated { probe?.summary } ?? "" }
            set { }
        }
    }
}
#endif
