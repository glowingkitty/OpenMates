// Cold and warm start timings of the web interface (TASK-6546, owner report on
// TestFlight 120: "dark screen, then a spinner, then the UI").
//
// The native side knows the steps before the page runs: when the process
// started (the moment of the tap), when the app finished launching, when the
// web view was created and when the start page was requested. It records them
// as wall-clock epoch milliseconds, so the page can put them on one line with
// its own steps (HTML received, scripts started, first paint, cached chat shown,
// socket open, sync done) and send the whole timeline through the opt-in,
// development-only timing upload (`/v1/settings/apple-startup-timings`).
// Timings only: no content, identifiers or credentials.
//
// iOS may pre-warm the process before the tap; it then runs only up to `main`,
// so a pre-warmed launch counts from the app's entry point instead.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.cold-start-timeline

import Foundation

@MainActor
enum WebShellLaunchTimes {
    enum Step: String, CaseIterable {
        case appInit = "shell-app-init"
        case launchFinished = "shell-launch-finished"
        case webViewCreated = "shell-webview-created"
        case loadStarted = "shell-load-started"
        case pageCommitted = "shell-page-committed"
    }

    private static var marks: [Step: Double] = [:]
    private static var processStartEpochMS: Double?

    static func nowEpochMS() -> Double { Date().timeIntervalSince1970 * 1000 }

    /// Records a step once per process; later calls keep the first time.
    static func mark(_ step: Step) {
        if step == .appInit, processStartEpochMS == nil { processStartEpochMS = Self.readProcessStart() }
        guard marks[step] == nil else { return }
        marks[step] = nowEpochMS()
    }

    /// What the page asks for: the zero point of this launch and the native steps.
    static func snapshot() -> [String: Any] {
        launchSnapshot(marks: marks, processStartEpochMS: processStartEpochMS,
                       prewarmed: ProcessInfo.processInfo.environment["ActivePrewarm"] == "1")
    }

    /// Pure for tests: a pre-warmed or unreadable process start counts from app entry.
    nonisolated static func launchSnapshot(marks: [Step: Double], processStartEpochMS: Double?,
                                           prewarmed: Bool) -> [String: Any] {
        let entry = marks[.appInit]
        let zero = (prewarmed ? nil : processStartEpochMS) ?? entry
        var steps: [String: Double] = [:]
        for (step, epoch) in marks { steps[step.rawValue] = epoch }
        var snapshot: [String: Any] = ["steps": steps, "prewarmed": prewarmed]
        if let zero { snapshot["zeroEpochMS"] = zero }
        return snapshot
    }

    /// The kernel's start time of this process, in epoch milliseconds.
    nonisolated private static func readProcessStart() -> Double? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0 else { return nil }
        let start = info.kp_proc.p_un.__p_starttime
        return Double(start.tv_sec) * 1000 + Double(start.tv_usec) / 1000
    }
}
