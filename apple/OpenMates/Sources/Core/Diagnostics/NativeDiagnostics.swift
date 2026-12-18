// Native diagnostics primitives for issue reports, debug sessions, and telemetry.
// Centralizes privacy-safe Apple logging so support reports include useful
// runtime context without collecting message plaintext, keys, tokens, cookies,
// request/response bodies, private file paths, or raw typed text.
// Mirrors the web log collector/action tracker shape with native-only signals.

// Specification: specifications/features/issue-reporting/specification.yml
// Assertions: issue-reporting.logs.authenticated-capture, issue-reporting.logs.role-aware-forwarding,
//             issue-reporting.logs.native-performance-metadata

import Foundation
import OSLog
#if os(iOS)
import UIKit
#if DEBUG
import SwiftUI
import QuartzCore
#endif
#endif
#if canImport(MetricKit)
import MetricKit
#endif

enum NativeClientLogLevel: String, Equatable {
    case debug
    case info
    case warning
    case error
}

struct NativeClientLogEntry: Equatable {
    let sequence: Int
    let timestamp: Date
    let level: NativeClientLogLevel
    let category: String
    let message: String

    func forwardingPayload() -> [String: Any] {
        [
            "timestamp": Int(timestamp.timeIntervalSince1970 * 1000),
            "level": level.forwardingValue,
            "message": "[\(category)] \(message)",
            "source": "apple_native",
        ]
    }
}

private extension NativeClientLogLevel {
    var forwardingValue: String {
        switch self {
        case .debug: return "debug"
        case .info: return "info"
        case .warning: return "warn"
        case .error: return "error"
        }
    }
}

enum NativeDiagnostics {
    private static let logger = Logger(subsystem: "org.openmates.app", category: "NativeDiagnostics")

    static func debug(_ message: String, category: String = "app") {
        record(level: .debug, category: category, message: message)
    }

    static func info(_ message: String, category: String = "app") {
        record(level: .info, category: category, message: message)
    }

    static func warning(_ message: String, category: String = "app") {
        record(level: .warning, category: category, message: message)
    }

    static func error(_ message: String, category: String = "app") {
        record(level: .error, category: category, message: message)
    }

    /// Records a structured event with scalar-only fields. This API cannot
    /// accept strings, URLs, paths, response bodies, or user-provided text.
    static func event(
        _ name: String,
        category: String,
        level: NativeClientLogLevel = .info,
        flags: [String: Bool] = [:],
        counts: [String: Int] = [:]
    ) {
        let safeName = NativeClientLogCollector.sanitize(name)
        let safeFlags = flags
            .sorted { $0.key < $1.key }
            .map { key, value in
                let safeKey = NativeClientLogCollector.sanitize(key)
                return "\(safeKey)=\(value)"
            }
        let safeCounts = counts
            .sorted { $0.key < $1.key }
            .map { key, value in
                let safeKey = NativeClientLogCollector.sanitize(key)
                return "\(safeKey)=\(value)"
            }
        let safeFields = (safeFlags + safeCounts).joined(separator: " ")
        let message = safeFields.isEmpty ? "event=\(safeName)" : "event=\(safeName) \(safeFields)"
        record(level: level, category: category, message: message)
    }

    /// Records only the static Swift error type and numeric code, never its
    /// localized description or associated values.
    static func failure(_ name: String, category: String, level: NativeClientLogLevel, error: Error) {
        let nsError = error as NSError
        let typeName = NativeClientLogCollector.sanitize(String(reflecting: type(of: error)))
        record(
            level: level,
            category: category,
            message: "event=\(NativeClientLogCollector.sanitize(name)) error_type=\(typeName) error_code=\(nsError.code)"
        )
    }

    static func record(level: NativeClientLogLevel, category: String, message: String) {
        guard level != .debug || NativeDiagnosticsPreferences.detailedDebugLoggingEnabled else { return }
        let safeCategory = NativeClientLogCollector.sanitize(category)
        let sanitized = NativeClientLogCollector.sanitize(message)
        switch level {
        case .debug:
            logger.debug("[\(safeCategory, privacy: .public)] \(sanitized, privacy: .public)")
        case .info:
            logger.info("[\(safeCategory, privacy: .public)] \(sanitized, privacy: .public)")
        case .warning:
            logger.warning("[\(safeCategory, privacy: .public)] \(sanitized, privacy: .public)")
        case .error:
            logger.error("[\(safeCategory, privacy: .public)] \(sanitized, privacy: .public)")
        }
        NativeClientLogCollector.shared.record(level: level, category: safeCategory, message: sanitized)
    }
}

final class NativeSyncDiagnosticsStore: @unchecked Sendable {
    static let shared = NativeSyncDiagnosticsStore()
    private static let maxPhases = 80

    private let lock = NSLock()
    private var phases: [[String: Any]] = []
    private var runCounter = 0
    private var currentRunID = "sync-run-0"

    private init() {}

    func record(level: NativeClientLogLevel, message: String) {
        let fields = Self.parseFields(message)
        lock.lock()
        if Self.startsNewRun(fields) {
            runCounter += 1
            currentRunID = "sync-run-\(runCounter)"
        }

        var phase: [String: Any] = [
            "recorded_at": NativeDiagnosticsDateFormatter.string(from: Date()),
            "level": level.forwardingValue,
            "run_id": currentRunID,
            "message": NativeClientLogCollector.sanitize(message),
        ]
        for (key, value) in fields {
            phase[key] = value
        }

        phases.append(phase)
        if phases.count > Self.maxPhases {
            phases.removeFirst(phases.count - Self.maxPhases)
        }
        lock.unlock()
    }

    func summary() -> [String: Any] {
        lock.lock()
        let snapshot = phases
        let runID = currentRunID
        lock.unlock()

        let warnings = snapshot.filter { ($0["level"] as? String) == "warn" }.count
        let duplicateWarnings = snapshot.filter { phase in
            let message = phase["message"] as? String ?? ""
            return message.localizedCaseInsensitiveContains("duplicate")
                || message.localizedCaseInsensitiveContains("dedup")
        }.count
        let elapsedValues = snapshot.compactMap { $0["elapsed_ms"] as? Int }
        return [
            "phase_count": snapshot.count,
            "warning_count": warnings,
            "duplicate_warning_count": duplicateWarnings,
            "latest_run_id": snapshot.last?["run_id"] as? String ?? runID,
            "slowest_elapsed_ms": elapsedValues.max() ?? 0,
            "recent_phases": Array(snapshot.suffix(20)),
        ]
    }

    func resetForTests() {
        lock.lock()
        phases.removeAll()
        runCounter = 0
        currentRunID = "sync-run-0"
        lock.unlock()
    }

    private static func startsNewRun(_ fields: [String: Any]) -> Bool {
        guard let phase = fields["phase"] as? String else { return false }
        return phase == "offlineColdLoad" || phase == "phase1a" || phase == "metadataSync"
    }

    private static func parseFields(_ message: String) -> [String: Any] {
        var fields: [String: Any] = [:]
        for token in message.split(separator: " ") {
            let parts = token.split(separator: "=", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { continue }
            let key = normalizeKey(parts[0])
            let rawValue = NativeClientLogCollector.sanitize(parts[1])
            if let intValue = Int(rawValue) {
                fields[key] = intValue
            } else {
                fields[key] = rawValue
            }
        }
        return fields
    }

    private static func normalizeKey(_ key: String) -> String {
        switch key {
        case "elapsedMs": return "elapsed_ms"
        case "chatCount": return "chat_count"
        case "totalChats": return "total_chats"
        case "duplicateCount": return "duplicate_count"
        case "duplicateEntries": return "duplicate_entries"
        default:
            return key.replacingOccurrences(of: "-", with: "_")
        }
    }
}

final class NativeClientLogCollector: @unchecked Sendable {
    static let shared = NativeClientLogCollector()
    private static let maxEntries = 500
    private static let maxImportantCarryover = 40
    private static let maxStringLength = 320

    private let lock = NSLock()
    private var entries: [NativeClientLogEntry] = []
    private var nextSequence = 1

    private init() {}

    func record(level: NativeClientLogLevel, category: String, message: String) {
        lock.lock()
        let entry = NativeClientLogEntry(
            sequence: nextSequence,
            timestamp: Date(),
            level: level,
            category: Self.sanitize(category),
            message: Self.sanitize(message)
        )
        nextSequence += 1
        entries.append(entry)
        pruneLocked()
        lock.unlock()
    }

    func resetForTests() {
        lock.lock()
        entries.removeAll()
        nextSequence = 1
        lock.unlock()
    }

    func entriesSnapshot(limit: Int, minimumLevel: NativeClientLogLevel? = nil) -> [NativeClientLogEntry] {
        lock.lock()
        let snapshot = entries
        lock.unlock()

        let filtered = snapshot.filter { entry in
            guard let minimumLevel else { return true }
            return Self.priority(entry.level) >= Self.priority(minimumLevel)
        }
        return Array(filtered.suffix(max(0, limit)))
    }

    func entriesAfter(sequence: Int, limit: Int, minimumLevel: NativeClientLogLevel? = nil) -> [NativeClientLogEntry] {
        lock.lock()
        let snapshot = entries
        lock.unlock()

        let filtered = snapshot.filter { entry in
            guard entry.sequence > sequence else { return false }
            guard let minimumLevel else { return true }
            return Self.priority(entry.level) >= Self.priority(minimumLevel)
        }
        return Array(filtered.prefix(max(0, limit)))
    }

    func logsAsText(limit: Int) -> String {
        entriesSnapshot(limit: limit).map { entry in
            "[\(NativeDiagnosticsDateFormatter.string(from: entry.timestamp))] [\(entry.level.rawValue.uppercased())] [\(entry.category)] \(entry.message)"
        }.joined(separator: "\n")
    }

    func issueLogPayload(issueId: String, pageURL: String) -> [String: Any] {
        [
            "issue_id": Self.sanitize(issueId),
            "logs_text": logsAsText(limit: 150),
            "page_url": Self.sanitize(pageURL),
            "user_agent": NativeDeviceInfo.userAgent,
        ]
    }

    static func sanitize(_ value: String) -> String {
        var sanitized = value
        let replacements: [(String, String)] = [
            (#"#[A-Za-z0-9_-]*key=[^\s\]]+"#, "#key=<redacted>"),
            (#"https?://[^\s\]]+"#, "<url>"),
            (#"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}"#, "<email>"),
            (#"\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b"#, "<ip-address>"),
            (#"\b[A-Za-z0-9._-]+@[A-Za-z0-9._-]+\b"#, "<user-at-host>"),
            (#"(?i)(authorization|password|token|secret|api[_-]?key)=([^\s&]+)"#, "$1=<redacted>"),
            (#"(?i)bearer\s+[A-Za-z0-9._~+/=-]+"#, "Bearer <redacted>"),
            (#"file://[^\s\]]+"#, "file://<redacted>"),
            (#"/(Users|private|var/mobile)/[^\s\]]+"#, "/<redacted-path>"),
            (#"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"#, "<id>"),
            (#"\b[A-Za-z0-9+/=_-]{48,}\b"#, "<blob>"),
        ]
        for (pattern, replacement) in replacements {
            sanitized = sanitized.replacingOccurrences(
                of: pattern,
                with: replacement,
                options: [.regularExpression, .caseInsensitive]
            )
        }
        if sanitized.count > maxStringLength {
            sanitized = String(sanitized.prefix(maxStringLength)) + " <truncated>"
        }
        return sanitized
    }

    static func sanitizeValue(_ value: Any) -> Any {
        if let string = value as? String { return sanitize(string) }
        if let bool = value as? Bool { return bool }
        if let number = value as? NSNumber { return number }
        if let dictionary = value as? [String: Any] {
            return dictionary.reduce(into: [String: Any]()) { result, item in
                result[sanitize(item.key)] = sanitizeValue(item.value)
            }
        }
        if let array = value as? [Any] {
            return array.map(sanitizeValue)
        }
        return String(describing: value)
    }

    private func pruneLocked() {
        guard entries.count > Self.maxEntries else { return }
        let overflow = entries.count - Self.maxEntries
        let importantCarryover = entries
            .prefix(max(0, overflow))
            .filter { $0.level == .warning || $0.level == .error }
            .suffix(Self.maxImportantCarryover)
        let remainingCapacity = max(0, Self.maxEntries - importantCarryover.count)
        entries = Array(importantCarryover) + Array(entries.suffix(remainingCapacity))
    }

    private static func priority(_ level: NativeClientLogLevel) -> Int {
        switch level {
        case .debug: return 0
        case .info: return 1
        case .warning: return 2
        case .error: return 3
        }
    }
}

final class NativeActionTracker: @unchecked Sendable {
    static let shared = NativeActionTracker()
    private static let maxActions = 80

    private let lock = NSLock()
    private var actions: [NativeActionEntry] = []

    private init() {}

    func recordRoute(_ route: String) {
        record(type: "route", label: route)
    }

    func recordControl(_ control: String) {
        record(type: "control", label: control)
    }

    func recordTextInput(_ _: String) {
        record(type: "text_input", label: "<suppressed>")
    }

    func record(type: String, label: String) {
        guard type != "text_input" else { return }
        let entry = NativeActionEntry(
            timestamp: Date(),
            type: NativeClientLogCollector.sanitize(type),
            label: NativeClientLogCollector.sanitize(label)
        )
        lock.lock()
        actions.append(entry)
        if actions.count > Self.maxActions {
            actions.removeFirst(actions.count - Self.maxActions)
        }
        lock.unlock()
    }

    func actionsAsText(limit: Int = 50) -> String {
        lock.lock()
        let snapshot = Array(actions.suffix(max(0, limit)))
        lock.unlock()

        return snapshot.map { entry in
            "[\(NativeDiagnosticsDateFormatter.string(from: entry.timestamp))] [\(entry.type)] \(entry.label)"
        }.joined(separator: "\n")
    }

    func resetForTests() {
        lock.lock()
        actions.removeAll()
        lock.unlock()
    }
}

private struct NativeActionEntry: Equatable {
    let timestamp: Date
    let type: String
    let label: String
}

struct NativeIssueContext {
    let consoleLogs: String
    let runtimeDebugState: [String: Any]
    let actionHistory: String
}

struct NativeDebugSessionResponse: Decodable {
    let active: Bool
    let debuggingId: String?
}

final class NativeIssueContextProvider: @unchecked Sendable {
    static let shared = NativeIssueContextProvider()

    private init() {}

    @MainActor
    func context(includeDiagnostics: Bool) -> NativeIssueContext {
        guard includeDiagnostics else {
            return NativeIssueContext(
                consoleLogs: "",
                runtimeDebugState: [
                    "platform": "apple_native",
                    "diagnostics_consent": "not_granted",
                ],
                actionHistory: "native:settings/report_issue"
            )
        }
        let actions = NativeActionTracker.shared.actionsAsText(limit: 50)
        var runtimeDebugState = NativeRuntimeSnapshotProvider.snapshot()
        runtimeDebugState["diagnostics_consent"] = "granted_for_issue"
        return NativeIssueContext(
            consoleLogs: NativeClientLogCollector.shared.logsAsText(limit: 150),
            runtimeDebugState: runtimeDebugState,
            actionHistory: actions.isEmpty ? "native:settings/report_issue" : actions
        )
    }
}

enum NativeRuntimeSnapshotProvider {
    @MainActor
    static func snapshot() -> [String: Any] {
        [
            "platform": "apple_native",
            "bundle_id": Bundle.main.bundleIdentifier ?? "org.openmates.app",
            "app_version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
            "app_build": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown",
            "native_diagnostics": [
                "generated_at": NativeDiagnosticsDateFormatter.string(from: Date()),
                "system_state": NativePerformanceMonitor.systemState(),
                "device_state": NativeDeviceInfo.deviceState(),
                "offline_inspection": NativeOfflineInspection.summary(),
                "frame_metrics": NativePerformanceMonitor.shared.summary(),
                "metric_kit": NativeMetricKitReporter.shared.latestSummaries(),
                "sync_summary": NativeSyncDiagnosticsStore.shared.summary(),
                "forwarder_status": NativeLogForwarder.shared.statusSnapshot(),
                "recent_warning_error_count": NativeClientLogCollector.shared.entriesSnapshot(limit: 200, minimumLevel: .warning).count,
            ],
        ]
    }
}

enum NativeOfflineInspection {
    static func summary() -> [String: Any] {
        [
            "mode": "counts_only",
            "chat_records": "not_inspected",
            "message_records": "not_inspected",
            "embed_records": "not_inspected",
            "encrypted_fields": "presence_and_lengths_only",
            "plaintext_excluded": true,
        ]
    }
}

final class NativePerformanceMonitor: @unchecked Sendable {
    static let shared = NativePerformanceMonitor()
    private static let maxSamples = 240
    private static let jankThresholdMS = 50

    private let lock = NSLock()
    private var frameDurationsMS: [Int] = []
    private var totalSampleCount = 0
    private var windowStartUptime: TimeInterval?
    private var windowFrames = 0
    private var windowHitchFrames = 0
    private var windowWorstFrameMS = 0
    /// Whole-session hang record (Apple's hang threshold is 250 ms): kept apart
    /// from the 240-frame ring so a 5-minute device session reports every hang.
    static let hangThresholdMS = 250
    private var sessionWorstFrameMS = 0
    private var sessionHangDurationsMS: [Int] = []
    /// One `perf_window` info entry per minute of foreground frames.
    static let windowSeconds: TimeInterval = 60
    #if os(iOS)
    @MainActor private var displayLinkProbe: NativeDisplayLinkProbe?
    #endif

    private init() {}

    func recordFrame(durationMS: Int, uptime: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        let duration = max(0, durationMS)
        lock.lock()
        totalSampleCount += 1
        frameDurationsMS.append(duration)
        if frameDurationsMS.count > Self.maxSamples {
            frameDurationsMS.removeFirst(frameDurationsMS.count - Self.maxSamples)
        }
        if duration < NativePerformanceSignals.suspensionThresholdMS {
            sessionWorstFrameMS = max(sessionWorstFrameMS, duration)
            if duration >= Self.hangThresholdMS { sessionHangDurationsMS.append(duration) }
        }
        let window = advanceWindowLocked(durationMS: duration, uptime: uptime)
        lock.unlock()
        NativePerformanceSignals.recordFrameGap(durationMS: duration)
        if let window {
            let counts = NativePerformanceSignals.windowCounts(
                frames: window.frames, hitchFrames: window.hitches, worstFrameMS: window.worst,
                memoryMB: NativePerformanceSignals.memoryFootprintMB())
            NativeDiagnostics.event("perf_window", category: "performance", counts: counts)
        }
    }

    /// Adds a frame to the current window; returns the finished window once it
    /// spans `windowSeconds`. Suspension gaps are not counted as frames.
    private func advanceWindowLocked(durationMS: Int, uptime: TimeInterval)
        -> (frames: Int, hitches: Int, worst: Int)? {
        guard durationMS < NativePerformanceSignals.suspensionThresholdMS else { return nil }
        let start = windowStartUptime ?? uptime
        windowStartUptime = start
        windowFrames += 1
        if durationMS >= Self.jankThresholdMS { windowHitchFrames += 1 }
        windowWorstFrameMS = max(windowWorstFrameMS, durationMS)
        guard uptime - start >= Self.windowSeconds else { return nil }
        let finished = (frames: windowFrames, hitches: windowHitchFrames, worst: windowWorstFrameMS)
        resetWindowLocked()
        return finished
    }

    private func resetWindowLocked() {
        windowStartUptime = nil
        windowFrames = 0
        windowHitchFrames = 0
        windowWorstFrameMS = 0
    }

    func summary() -> [String: Any] {
        lock.lock()
        let samples = frameDurationsMS
        let totalSampleCount = self.totalSampleCount
        let session: [String: Any] = [
            "session_worst_frame_ms": sessionWorstFrameMS,
            "session_hang_count": sessionHangDurationsMS.count,
            "session_hangs_ms": sessionHangDurationsMS.suffix(20).map(String.init).joined(separator: "/"),
        ]
        lock.unlock()

        guard !samples.isEmpty else {
            return [
                "sample_count": 0,
                "total_sample_count": totalSampleCount,
                "status": "no_recent_frame_samples",
            ].merging(session) { current, _ in current }
        }
        let total = samples.reduce(0, +)
        let averageFrameMS = Double(total) / Double(samples.count)
        let averageFPS = averageFrameMS > 0 ? 1000 / averageFrameMS : 0
        return [
            "sample_count": samples.count,
            "total_sample_count": totalSampleCount,
            "average_fps": (averageFPS * 10).rounded() / 10,
            "worst_frame_ms": samples.max() ?? 0,
            "jank_count": samples.filter { $0 >= Self.jankThresholdMS }.count,
        ].merging(session) { current, _ in current }
    }

    func resetForTests() {
        lock.lock()
        frameDurationsMS.removeAll()
        sessionWorstFrameMS = 0
        sessionHangDurationsMS.removeAll()
        resetWindowLocked()
        lock.unlock()
    }

    @MainActor
    func startSampling() {
        #if os(iOS)
        guard displayLinkProbe == nil else { return }
        let probe = NativeDisplayLinkProbe { [weak self] durationMS in
            self?.recordFrame(durationMS: durationMS)
        }
        displayLinkProbe = probe
        probe.start()
        #endif
    }

    /// Stops the frame clock (app in background) so the resume gap is never
    /// reported as a stall; the partial window is dropped.
    @MainActor
    func stopSampling() {
        #if os(iOS)
        displayLinkProbe?.stop()
        displayLinkProbe = nil
        #endif
        lock.lock()
        resetWindowLocked()
        lock.unlock()
    }

    @MainActor
    func isSamplingForTests() -> Bool {
        #if os(iOS)
        return displayLinkProbe != nil
        #else
        return false
        #endif
    }

    static func systemState() -> [String: Any] {
        var state: [String: Any] = [
            "thermal_state": String(describing: ProcessInfo.processInfo.thermalState),
        ]
        #if os(iOS) || os(macOS)
        state["low_power_mode"] = ProcessInfo.processInfo.isLowPowerModeEnabled
        #endif
        return state
    }
}

#if os(iOS)
@MainActor
private final class NativeDisplayLinkProbe {
    private var displayLink: CADisplayLink?
    private var previousTimestamp: CFTimeInterval?
    private let onFrame: @Sendable (Int) -> Void

    init(onFrame: @escaping @Sendable (Int) -> Void) {
        self.onFrame = onFrame
    }

    func start() {
        guard displayLink == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    func stop() {
        displayLink?.invalidate()
        displayLink = nil
        previousTimestamp = nil
    }

    @objc private func tick(_ link: CADisplayLink) {
        #if DEBUG
        NativeComposerReactionMetrics.shared.displayRefreshed(at: link.timestamp)
        #endif
        defer { previousTimestamp = link.timestamp }
        guard let previousTimestamp else { return }
        let durationMS = Int((link.timestamp - previousTimestamp) * 1000)
        onFrame(durationMS)
    }
}
#endif

final class NativeMetricKitReporter: NSObject, @unchecked Sendable {
    static let shared = NativeMetricKitReporter()
    private static let maxSummaries = 12

    private let lock = NSLock()
    private var summaries: [[String: Any]] = []
    private var hasStarted = false

    private override init() {}

    func recordSummary(_ summary: [String: Any]) {
        let sanitized = NativeClientLogCollector.sanitizeValue(summary) as? [String: Any] ?? [:]
        lock.lock()
        summaries.append(sanitized)
        if summaries.count > Self.maxSummaries {
            summaries.removeFirst(summaries.count - Self.maxSummaries)
        }
        lock.unlock()
    }

    func start() {
        lock.lock()
        guard !hasStarted else {
            lock.unlock()
            return
        }
        hasStarted = true
        lock.unlock()

        #if canImport(MetricKit)
        MXMetricManager.shared.add(self)
        #if os(iOS) || os(macOS)
        // A report lost before upload (app killed, server rejection) is still in the
        // system's recent payloads; forward those not yet forwarded once per launch.
        if NativeStartupTimings.canCollectMetricKit() {
            forwardPilotDiagnostics(MXMetricManager.shared.pastDiagnosticPayloads)
        }
        #endif
        #endif
    }

    func stop() {
        lock.lock()
        let wasStarted = hasStarted
        hasStarted = false
        lock.unlock()

        #if canImport(MetricKit)
        if wasStarted {
            MXMetricManager.shared.remove(self)
        }
        #endif
    }

    func latestSummaries() -> [[String: Any]] {
        lock.lock()
        let snapshot = summaries
        lock.unlock()
        if snapshot.isEmpty {
            return [[
                "status": "unavailable",
                "reason": "no_recent_metric_kit_reports",
            ]]
        }
        return snapshot
    }

    func resetForTests() {
        lock.lock()
        summaries.removeAll()
        hasStarted = false
        lock.unlock()
    }

    func isStartedForTests() -> Bool {
        lock.lock()
        let started = hasStarted
        lock.unlock()
        return started
    }
}

#if canImport(MetricKit)
extension NativeMetricKitReporter: MXMetricManagerSubscriber {
    func didReceive(_ payloads: [MXMetricPayload]) {
        for payload in payloads {
            recordMetricKitCounts(type: "metric", counts: NativePerformanceSignals.record(payload))
            #if os(iOS) || os(macOS)
            if NativeStartupTimings.canCollectMetricKit() {
                let report = NativePilotMetricReport(payload)
                Task { @MainActor in NativeStartupTimings.receiveMetricKit(report) }
            }
            #endif
        }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            recordMetricKitCounts(type: "diagnostic", counts: NativePerformanceSignals.record(payload))
        }
        #if os(iOS) || os(macOS)
        if NativeStartupTimings.canCollectMetricKit() { forwardPilotDiagnostics(payloads) }
        #endif
    }

    #if os(iOS) || os(macOS)
    /// Forwards each diagnostic payload to the pilot once, keyed by its end time, so the
    /// live delivery and the launch-time replay of past payloads never send it twice.
    private func forwardPilotDiagnostics(_ payloads: [MXDiagnosticPayload]) {
        let key = "native_pilot_forwarded_diagnostic_ends"
        var forwarded = UserDefaults.standard.array(forKey: key) as? [Double] ?? []
        for payload in payloads where !(payload.hangDiagnostics ?? []).isEmpty {
            let end = payload.timeStampEnd.timeIntervalSince1970
            guard !forwarded.contains(end) else { continue }
            forwarded.append(end)
            let report = NativePilotMetricReport(payload)
            Task { @MainActor in NativeStartupTimings.receiveMetricKit(report) }
        }
        UserDefaults.standard.set(Array(forwarded.suffix(32)), forKey: key)
    }
    #endif

    private func recordMetricKitCounts(type: String, counts: [String: Int]) {
        var summary: [String: Any] = [
            "report_type": type,
            "received_at": NativeDiagnosticsDateFormatter.string(from: Date()),
        ]
        summary.merge(counts) { _, new in new }
        recordSummary(summary)
    }
}
#endif

final class NativeLogForwarder: @unchecked Sendable {
    static let shared = NativeLogForwarder()
    private static let defaultFlushIntervalNanoseconds: UInt64 = 30_000_000_000
    private static let adminFlushIntervalNanoseconds: UInt64 = 15_000_000_000
    /// Batches per admin flush; a backlog after an offline spell drains over a few flushes.
    static let maxAdminBatchesPerFlush = 5

    private let lock = NSLock()
    private var defaultTelemetryTask: Task<Void, Never>?
    private var debugSessionTask: Task<Void, Never>?
    private var lastDefaultTelemetrySequence = 0
    private var lastDebugSessionSequence = 0
    private var activeDebuggingID: String?
    private var lastDefaultFlushAt: Date?
    private var lastDefaultFlushStatus = "never"
    private var lastDefaultFlushCount = 0
    private var lastDebugFlushAt: Date?
    private var lastDebugFlushStatus = "never"
    private var lastDebugFlushCount = 0
    private var adminForwardingTask: Task<Void, Never>?
    private var lastAdminSequence = 0
    private var lastAdminFlushAt: Date?
    private var lastAdminFlushStatus = "never"
    private var lastAdminFlushCount = 0
    private let sessionPseudonym = UUID().uuidString.lowercased()

    private init() {}

    static func debugSessionPayload(debuggingID: String) -> [String: Any] {
        debugSessionPayload(
            debuggingID: debuggingID,
            entries: NativeClientLogCollector.shared.entriesSnapshot(limit: 50)
        )
    }

    static func debugSessionPayload(debuggingID: String, entries: [NativeClientLogEntry]) -> [String: Any] {
        [
            "debugging_id": NativeClientLogCollector.sanitize(debuggingID),
            "logs": entries.map { $0.forwardingPayload() },
            "metadata": defaultMetadata(pageURL: "apple://native"),
        ]
    }

    static func defaultTelemetryPayload(
        isAuthenticated: Bool,
        optedOut: Bool,
        installPseudonym: String = UUID().uuidString.lowercased()
    ) -> [String: Any]? {
        guard isAuthenticated, !optedOut else { return nil }
        let entries = NativeClientLogCollector.shared.entriesSnapshot(limit: 50, minimumLevel: .warning)
        return defaultTelemetryPayload(entries: entries, sessionPseudonym: installPseudonym)
    }

    static func defaultTelemetryPayload(entries: [NativeClientLogEntry], sessionPseudonym: String) -> [String: Any]? {
        let logs = entries.map { $0.forwardingPayload() }
        guard !logs.isEmpty else { return nil }
        let backendSessionID = backendUUID(sessionPseudonym)
        return [
            "logs": logs,
            "metadata": [
                "userAgent": NativeDeviceInfo.userAgent,
                "pageUrl": "apple://native",
                "tabId": backendSessionID,
            ],
            "session_pseudonym": backendSessionID,
        ]
    }

    func startDefaultTelemetry(intervalNanoseconds: UInt64 = defaultFlushIntervalNanoseconds) {
        lock.lock()
        if defaultTelemetryTask != nil {
            lock.unlock()
            return
        }
        defaultTelemetryTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.flushDefaultTelemetry()
                try? await Task.sleep(nanoseconds: intervalNanoseconds)
            }
        }
        lock.unlock()
    }

    func stopDefaultTelemetry() {
        lock.lock()
        defaultTelemetryTask?.cancel()
        defaultTelemetryTask = nil
        lock.unlock()
    }

    /// Administrator payload for `POST /v1/admin/client-logs` (all levels,
    /// web `clientLogForwarder` admin mode); nil for an empty batch.
    static func adminPayload(entries: [NativeClientLogEntry]) -> [String: Any]? {
        guard !entries.isEmpty else { return nil }
        return [
            "logs": entries.map { $0.forwardingPayload() },
            "metadata": defaultMetadata(pageURL: "apple://native"),
        ]
    }

    /// Starts all-level forwarding for a signed-in administrator. The server
    /// re-checks the admin role on every batch, so a stale start is refused there.
    func startAdminForwarding(intervalNanoseconds: UInt64 = adminFlushIntervalNanoseconds) {
        lock.lock()
        defer { lock.unlock() }
        guard adminForwardingTask == nil else { return }
        adminForwardingTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.flushAdminLogs()
                try? await Task.sleep(nanoseconds: intervalNanoseconds)
            }
        }
    }

    func stopAdminForwarding() {
        lock.lock()
        adminForwardingTask?.cancel()
        adminForwardingTask = nil
        lock.unlock()
    }

    func flushAdminLogs() async {
        var sentCount = 0
        var status = "empty"
        for _ in 0..<Self.maxAdminBatchesPerFlush {
            let lastSequence = readLastAdminSequence()
            let entries = NativeClientLogCollector.shared.entriesAfter(sequence: lastSequence, limit: 50)
            guard let payload = Self.adminPayload(entries: entries) else { break }
            guard await post(path: "/v1/admin/client-logs", payload: payload) else {
                status = "failed"
                break
            }
            updateLastAdminSequence(entries.last?.sequence ?? lastSequence)
            sentCount += entries.count
            status = "sent"
        }
        updateAdminFlush(status: status, count: sentCount)
    }

    private func readLastAdminSequence() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return lastAdminSequence
    }

    private func updateLastAdminSequence(_ sequence: Int) {
        lock.lock()
        lastAdminSequence = max(lastAdminSequence, sequence)
        lock.unlock()
    }

    private func updateAdminFlush(status: String, count: Int) {
        lock.lock()
        lastAdminFlushAt = Date()
        lastAdminFlushStatus = status
        lastAdminFlushCount = count
        lock.unlock()
    }

    func isAdminForwardingRunning() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return adminForwardingTask != nil
    }

    func startDebugSession(debuggingID: String, intervalNanoseconds: UInt64 = defaultFlushIntervalNanoseconds) {
        let safeDebuggingID = NativeClientLogCollector.sanitize(debuggingID)
        lock.lock()
        activeDebuggingID = safeDebuggingID
        debugSessionTask?.cancel()
        debugSessionTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.flushDebugSession(debuggingID: safeDebuggingID)
                try? await Task.sleep(nanoseconds: intervalNanoseconds)
            }
        }
        lock.unlock()
    }

    func stopDebugSession() {
        lock.lock()
        debugSessionTask?.cancel()
        debugSessionTask = nil
        activeDebuggingID = nil
        lock.unlock()
    }

    func syncActiveDebugSession() async {
        do {
            let response: NativeDebugSessionResponse = try await APIClient.shared.request(
                .get,
                path: "/v1/settings/debug-session"
            )
            if response.active, let debuggingID = response.debuggingId, !debuggingID.isEmpty {
                startDebugSession(debuggingID: debuggingID)
            } else {
                stopDebugSession()
            }
        } catch {
            NativeClientLogCollector.shared.record(
                level: .warning,
                category: "native_log_forwarder",
                message: "Checking active debug session failed: \(error.localizedDescription)"
            )
        }
    }

    func flushDefaultTelemetry() async {
        guard !NativeDiagnosticsPreferences.defaultTelemetryOptedOut else {
            updateDefaultFlush(status: "opted_out", count: 0)
            return
        }
        let lastSequence = readLastDefaultTelemetrySequence()
        let entries = NativeClientLogCollector.shared.entriesAfter(sequence: lastSequence, limit: 50, minimumLevel: .warning)
        guard let payload = Self.defaultTelemetryPayload(entries: entries, sessionPseudonym: sessionPseudonym) else {
            updateDefaultFlush(status: "empty", count: 0)
            return
        }
        let sent = await post(path: "/v1/client-logs", payload: payload)
        if sent {
            updateLastDefaultTelemetrySequence(entries.last?.sequence ?? lastSequence)
        }
        updateDefaultFlush(status: sent ? "sent" : "failed", count: entries.count)
    }

    func flushDebugSession(debuggingID: String) async {
        let lastSequence = readLastDebugSessionSequence()
        let entries = NativeClientLogCollector.shared.entriesAfter(sequence: lastSequence, limit: 50)
        guard !entries.isEmpty else {
            updateDebugFlush(status: "empty", count: 0)
            return
        }
        let payload = Self.debugSessionPayload(debuggingID: debuggingID, entries: entries)
        let sent = await post(path: "/v1/settings/debug-logs", payload: payload)
        if sent {
            updateLastDebugSessionSequence(entries.last?.sequence ?? lastSequence)
        }
        updateDebugFlush(status: sent ? "sent" : "failed", count: entries.count)
    }

    func flushForIssueReport() async {
        await flushDefaultTelemetry()
        if isAdminForwardingRunning() {
            await flushAdminLogs()
        }
        if let debuggingID = currentDebuggingID() {
            await flushDebugSession(debuggingID: debuggingID)
        }
    }

    func statusSnapshot() -> [String: Any] {
        lock.lock()
        let snapshot: [String: Any] = [
            "default_telemetry_running": defaultTelemetryTask != nil,
            "default_telemetry_opted_out": NativeDiagnosticsPreferences.defaultTelemetryOptedOut,
            "debug_session_running": debugSessionTask != nil,
            "debug_session_active": activeDebuggingID != nil,
            "last_default_flush_at": lastDefaultFlushAt.map(NativeDiagnosticsDateFormatter.string(from:)) ?? "never",
            "last_default_flush_status": lastDefaultFlushStatus,
            "last_default_flush_count": lastDefaultFlushCount,
            "last_debug_flush_at": lastDebugFlushAt.map(NativeDiagnosticsDateFormatter.string(from:)) ?? "never",
            "last_debug_flush_status": lastDebugFlushStatus,
            "last_debug_flush_count": lastDebugFlushCount,
            "admin_forwarding_running": adminForwardingTask != nil,
            "last_admin_flush_at": lastAdminFlushAt.map(NativeDiagnosticsDateFormatter.string(from:)) ?? "never",
            "last_admin_flush_status": lastAdminFlushStatus,
            "last_admin_flush_count": lastAdminFlushCount,
        ]
        lock.unlock()
        return snapshot
    }

    func resetForTests() {
        lock.lock()
        defaultTelemetryTask?.cancel()
        debugSessionTask?.cancel()
        adminForwardingTask?.cancel()
        defaultTelemetryTask = nil
        debugSessionTask = nil
        adminForwardingTask = nil
        lastAdminSequence = 0
        lastAdminFlushAt = nil
        lastAdminFlushStatus = "never"
        lastAdminFlushCount = 0
        activeDebuggingID = nil
        lastDefaultTelemetrySequence = 0
        lastDebugSessionSequence = 0
        lastDefaultFlushAt = nil
        lastDefaultFlushStatus = "never"
        lastDefaultFlushCount = 0
        lastDebugFlushAt = nil
        lastDebugFlushStatus = "never"
        lastDebugFlushCount = 0
        lock.unlock()
    }

    func isDefaultTelemetryRunningForTests() -> Bool {
        lock.lock()
        let running = defaultTelemetryTask != nil
        lock.unlock()
        return running
    }

    private func post(path: String, payload: [String: Any]) async -> Bool {
        do {
            let data = try JSONSerialization.data(withJSONObject: payload)
            let _: Data = try await APIClient.shared.request(.post, path: path, body: JSONRawBody(data: data))
            return true
        } catch {
            NativeClientLogCollector.shared.record(
                level: .warning,
                category: "native_log_forwarder",
                message: "Forwarding to \(path) failed: \(error.localizedDescription)"
            )
            return false
        }
    }

    private func currentDebuggingID() -> String? {
        lock.lock()
        let value = activeDebuggingID
        lock.unlock()
        return value
    }

    private func updateDefaultFlush(status: String, count: Int) {
        lock.lock()
        lastDefaultFlushAt = Date()
        lastDefaultFlushStatus = status
        lastDefaultFlushCount = count
        lock.unlock()
    }

    private func updateDebugFlush(status: String, count: Int) {
        lock.lock()
        lastDebugFlushAt = Date()
        lastDebugFlushStatus = status
        lastDebugFlushCount = count
        lock.unlock()
    }

    private func readLastDefaultTelemetrySequence() -> Int {
        lock.lock()
        let value = lastDefaultTelemetrySequence
        lock.unlock()
        return value
    }

    private func updateLastDefaultTelemetrySequence(_ sequence: Int) {
        lock.lock()
        lastDefaultTelemetrySequence = max(lastDefaultTelemetrySequence, sequence)
        lock.unlock()
    }

    private func readLastDebugSessionSequence() -> Int {
        lock.lock()
        let value = lastDebugSessionSequence
        lock.unlock()
        return value
    }

    private func updateLastDebugSessionSequence(_ sequence: Int) {
        lock.lock()
        lastDebugSessionSequence = max(lastDebugSessionSequence, sequence)
        lock.unlock()
    }

    private static func defaultMetadata(pageURL: String) -> [String: String] {
        [
            "userAgent": NativeDeviceInfo.userAgent,
            "pageUrl": NativeClientLogCollector.sanitize(pageURL),
            "tabId": NativeInstallPseudonym.value,
        ]
    }

    private static func backendUUID(_ value: String) -> String {
        UUID(uuidString: value)?.uuidString.lowercased() ?? UUID().uuidString.lowercased()
    }
}

private enum NativeInstallPseudonym {
    private static let key = "openmates.nativeInstallPseudonym"

    static var value: String {
        if let existing = UserDefaults.standard.string(forKey: key), UUID(uuidString: existing) != nil {
            return existing.lowercased()
        }
        let created = UUID().uuidString.lowercased()
        UserDefaults.standard.set(created, forKey: key)
        return created
    }
}

enum NativeDiagnosticsPreferences {
    private static let defaultTelemetryOptOutKey = "openmates.defaultTelemetryOptedOut"
    private static let detailedDebugLoggingKey = "openmates.detailedDebugLoggingEnabled"

    static var defaultTelemetryOptedOut: Bool {
        defaultTelemetryOptedOut(defaults: .standard)
    }

    static func defaultTelemetryOptedOut(defaults: UserDefaults) -> Bool {
        defaults.bool(forKey: defaultTelemetryOptOutKey)
    }

    static func setDefaultTelemetryOptedOut(_ optedOut: Bool, defaults: UserDefaults = .standard) {
        defaults.set(optedOut, forKey: defaultTelemetryOptOutKey)
    }

    static var detailedDebugLoggingEnabled: Bool {
        detailedDebugLoggingEnabled(defaults: .standard)
    }

    static func detailedDebugLoggingEnabled(defaults: UserDefaults) -> Bool {
        defaults.bool(forKey: detailedDebugLoggingKey)
    }

    static func setDetailedDebugLoggingEnabled(_ enabled: Bool, defaults: UserDefaults = .standard) {
        defaults.set(enabled, forKey: detailedDebugLoggingKey)
    }
}

private enum NativeDeviceInfo {
    static var userAgent: String {
        #if os(iOS)
        return "OpenMates-Apple/iOS"
        #elseif os(macOS)
        return "OpenMates-Apple/macOS"
        #else
        return "OpenMates-Apple"
        #endif
    }

    @MainActor
    static func deviceState() -> [String: Any] {
        var state: [String: Any] = [
            "app_version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
            "app_build": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown",
            "os_version": ProcessInfo.processInfo.operatingSystemVersionString,
            "physical_memory_mb": Int(ProcessInfo.processInfo.physicalMemory / 1_048_576),
            "processor_count": ProcessInfo.processInfo.processorCount,
        ]
        #if os(iOS)
        state["device_model"] = modelIdentifier()
        state["battery_state"] = batteryState()
        state["battery_level_percent"] = batteryLevelPercent()
        #elseif os(macOS)
        state["device_model"] = "mac"
        #endif
        return state
    }

    #if os(iOS)
    private static func modelIdentifier() -> String {
        var systemInfo = utsname()
        uname(&systemInfo)
        let mirror = Mirror(reflecting: systemInfo.machine)
        let identifier = mirror.children.reduce(into: "") { result, element in
            guard let value = element.value as? Int8, value != 0 else { return }
            result.append(String(UnicodeScalar(UInt8(value))))
        }
        return NativeClientLogCollector.sanitize(identifier)
    }

    @MainActor
    private static func batteryState() -> String {
        UIDevice.current.isBatteryMonitoringEnabled = true
        switch UIDevice.current.batteryState {
        case .unknown: return "unknown"
        case .unplugged: return "unplugged"
        case .charging: return "charging"
        case .full: return "full"
        @unknown default: return "unknown"
        }
    }

    @MainActor
    private static func batteryLevelPercent() -> Int {
        UIDevice.current.isBatteryMonitoringEnabled = true
        let level = UIDevice.current.batteryLevel
        guard level >= 0 else { return -1 }
        return Int((level * 100).rounded())
    }
    #endif
}

private enum NativeDiagnosticsDateFormatter {
    static func string(from date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }
}

#if DEBUG && os(iOS)
// Opt-in, content-free timing from an accepted UIKit input event to the first
// display refresh after the actual send-button ready state has drawn.
@MainActor
final class NativeComposerReactionMetrics {
    static let shared = NativeComposerReactionMetrics()
    private var revision = 0
    private var eventTime: CFTimeInterval?
    private var readyDrawTime: CFTimeInterval?
    private var elapsedMS: Double?
    static var enabled: Bool {
        guard DevPreviewLaunchConfiguration.current?.surface == .chatOpening else { return false }
        return ProcessInfo.processInfo.arguments.contains("--ui-test-performance-metrics")
            || ProcessInfo.processInfo.environment["UI_TEST_PERFORMANCE_METRICS"] == "1"
    }
    func begin(editorID: String?) -> Int? {
        guard Self.enabled, editorID == "message-editor" else { return nil }
        revision += 1
        eventTime = CACurrentMediaTime()
        readyDrawTime = nil
        elapsedMS = nil
        return revision
    }
    func reject(_ token: Int?) {
        guard token == revision else { return }
        eventTime = nil; readyDrawTime = nil; elapsedMS = nil
    }
    func readyButtonDidDraw() {
        guard Self.enabled, eventTime != nil, readyDrawTime == nil, elapsedMS == nil else { return }
        readyDrawTime = CACurrentMediaTime()
    }
    func displayRefreshed(at timestamp: CFTimeInterval) {
        guard let eventTime, let readyDrawTime, elapsedMS == nil, timestamp >= readyDrawTime else { return }
        elapsedMS = (timestamp - eventTime) * 1000
    }
    var summary: String {
        let elapsed = elapsedMS.map { String(format: "%.3f", $0) } ?? "pending"
        return "input-event-revision=\(revision); input-render-ms=\(elapsed); input-render-status=\(elapsedMS == nil ? "pending" : "presented")"
    }
}

struct NativeComposerReadyRenderProbe: UIViewRepresentable {
    let enabled: Bool
    func makeUIView(context: Context) -> PaintProbe {
        let view = PaintProbe()
        view.isOpaque = false
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        view.contentMode = .redraw
        return view
    }
    func updateUIView(_ view: PaintProbe, context: Context) {
        view.ready = enabled
        view.setNeedsDisplay()
    }
    final class PaintProbe: UIView {
        var ready = false
        override func draw(_ rect: CGRect) {
            guard ready, window != nil, bounds.width > 0, bounds.height > 0 else { return }
            NativeComposerReactionMetrics.shared.readyButtonDidDraw()
        }
    }
}
#endif
