// The switch between the native SwiftUI interface and the web interface (the
// web app inside a thin native shell, owner decision 19 Dec, TASK-4146).
//
// The web interface is iPhone and iPad only for now; macOS stays native. The
// choice is stored on the device. A launch argument (`--app-interface web` or
// `--app-interface native`) wins for tests, and the link
// `openmates://app-interface/web` (or `/native`) switches it on a device
// without new native UI. Release builds (TestFlight) start in the web
// interface (owner, 19 Dec); Debug builds, which the simulator UI suites use,
// stay native so those suites keep testing the native interface. Native
// remains a fallback for one or two builds.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.switch.persisted-choice

import Foundation
import Combine

enum AppInterfaceMode: String, Sendable, Equatable {
    case native
    case web

    /// The interface a fresh install starts with.
    #if DEBUG
    static let defaultMode: AppInterfaceMode = .native
    #else
    static let defaultMode: AppInterfaceMode = .web
    #endif

    /// Whether this platform can show the web interface at all.
    static var isWebInterfaceAvailable: Bool {
        #if os(iOS)
        true
        #else
        false
        #endif
    }

    static let storageKey = "openmates.appInterface.mode.v1"
    static let launchArgument = "--app-interface"

    /// The mode for this launch: test argument, then stored choice, then default.
    static func resolve(arguments: [String], stored: String?) -> AppInterfaceMode {
        guard isWebInterfaceAvailable else { return .native }
        if let index = arguments.firstIndex(of: launchArgument), arguments.indices.contains(index + 1),
           let forced = AppInterfaceMode(rawValue: arguments[index + 1]) {
            return forced
        }
        if let stored, let mode = AppInterfaceMode(rawValue: stored) { return mode }
        return defaultMode
    }

    /// `openmates://app-interface/web` or `openmates://app-interface/native`.
    static func requested(by url: URL) -> AppInterfaceMode? {
        guard url.scheme?.lowercased() == "openmates", url.host?.lowercased() == "app-interface" else { return nil }
        let value = url.pathComponents.last(where: { $0 != "/" })?.lowercased() ?? ""
        return AppInterfaceMode(rawValue: value)
    }
}

/// The live interface choice. Native views and the web shell both read it.
@MainActor
final class AppInterfaceSettings: ObservableObject {
    static let shared = AppInterfaceSettings()

    @Published private(set) var mode: AppInterfaceMode

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard, arguments: [String] = ProcessInfo.processInfo.arguments) {
        self.defaults = defaults
        mode = AppInterfaceMode.resolve(arguments: arguments, stored: defaults.string(forKey: AppInterfaceMode.storageKey))
    }

    /// Mode for launch-time decisions before SwiftUI state exists.
    nonisolated static func launchMode() -> AppInterfaceMode {
        AppInterfaceMode.resolve(arguments: ProcessInfo.processInfo.arguments,
                                 stored: UserDefaults.standard.string(forKey: AppInterfaceMode.storageKey))
    }

    func select(_ newMode: AppInterfaceMode) {
        let effective = AppInterfaceMode.isWebInterfaceAvailable ? newMode : .native
        defaults.set(effective.rawValue, forKey: AppInterfaceMode.storageKey)
        guard effective != mode else { return }
        NativeDiagnostics.info("App interface switched to \(effective.rawValue)", category: "app_interface")
        mode = effective
    }

    /// Handles the switch link; returns true when the URL was a switch request.
    @discardableResult
    func handle(url: URL) -> Bool {
        guard let requested = AppInterfaceMode.requested(by: url) else { return false }
        select(requested)
        return true
    }
}
