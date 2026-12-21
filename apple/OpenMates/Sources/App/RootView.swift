// Root view controller — switches between auth flow and main app
// based on AuthManager state, mirroring the web app's +page.svelte logic.

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/apps/web_app/src/routes/+page.svelte
//          (top-level routing: unauthenticated → landing, authenticated → app)
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.layout.responsive-history

import SwiftUI
#if os(iOS)
import UIKit
#endif
#if os(macOS)
import AppKit
#endif

/// Component testing pages are a Debug Simulator capability, never a device or macOS route.
enum NativeComponentPreviewAvailability {
    static var isEnabled: Bool {
        #if DEBUG && targetEnvironment(simulator)
        true
        #else
        false
        #endif
    }
}

struct RootView: View {
    let launchCommand: AppWindowLaunchCommand?

    @State private var workspaceViewportWidth: CGFloat = 0

    @EnvironmentObject var authManager: AuthManager
    @ObservedObject private var interfaceSettings = AppInterfaceSettings.shared
    #if os(iOS)
    @Environment(\.isExternalDisplayScene) private var isExternalDisplayScene
    #endif
    #if os(iOS)
    @StateObject private var externalDisplayCoordinator = ExternalDisplayCoordinator.shared
    #endif
    #if DEBUG && targetEnvironment(simulator)
    @State private var devPreviewConfiguration = DevPreviewLaunchConfiguration.current
    #endif

    init(launchCommand: AppWindowLaunchCommand? = nil) {
        self.launchCommand = launchCommand
    }

    var body: some View {
        Group {
            #if DEBUG && targetEnvironment(simulator)
            if let devPreviewConfiguration {
                DevPreviewRootView(configuration: devPreviewConfiguration)
                    .id(devPreviewConfiguration)
            } else {
                interfaceContent
            }
            #else
            interfaceContent
            #endif
        }
        .environment(\.workspaceViewportWidth, workspaceViewportWidth)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { workspaceViewportWidth = $0 }
        .task {
            // Pre-warm the shared web card renderer after first paint (WebCardRenderer.swift).
            guard WebCardFeature.isEnabled, interfaceSettings.mode == .native else { return }
            try? await Task.sleep(for: .milliseconds(800))
            WebCardRenderer.shared.warmUp()
        }
        #if os(iOS)
        .overlay {
            if !isExternalDisplayScene && externalDisplayCoordinator.shouldShowPhoneController {
                ExternalDisplayControllerView()
                    .environmentObject(externalDisplayCoordinator)
                    .transition(.opacity)
            }
        }
        .onAppear {
            externalDisplayCoordinator.refreshConnectedDisplays()
        }
        #endif
        .animation(.easeInOut(duration: 0.3), value: authManager.state)
        .modifier(MacWindowChromeModifier())
        #if DEBUG && targetEnvironment(simulator)
        .onOpenURL { url in
            // Fixture switching is only available in an isolated preview process.
            // A regular app has already started account services and must not be
            // relabelled as an isolated preview after startup.
            guard DevPreviewLaunchConfiguration.current != nil else { return }
            if let configuration = DevPreviewLaunchConfiguration.parse(url: url) {
                devPreviewConfiguration = configuration
            }
        }
        #endif
    }

    /// The web interface (TASK-4146) on the phone's own screen; native otherwise.
    @ViewBuilder
    private var interfaceContent: some View {
        #if os(iOS)
        if interfaceSettings.mode == .web && !isExternalDisplayScene {
            WebShellHostView()
                .ignoresSafeArea()
        } else {
            rootContent
        }
        #else
        rootContent
        #endif
    }

    @ViewBuilder
    private var rootContent: some View {
        switch authManager.state {
        case .initializing:
            LaunchScreen()

        case .unauthenticated:
            MainAppView(launchCommand: launchCommand)
                .transition(.opacity)

        case .needsDeviceVerification(let type):
            DeviceVerificationView(verificationType: type)
                .transition(.opacity)

        case .authenticated:
            MainAppView(launchCommand: launchCommand)
                .transition(.opacity)
        }
    }
}

#if os(iOS)
private struct ExternalDisplaySceneKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var isExternalDisplayScene: Bool {
        get { self[ExternalDisplaySceneKey.self] }
        set { self[ExternalDisplaySceneKey.self] = newValue }
    }
}
#endif

struct MacWindowChromeModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if os(macOS)
        content
            // SwiftUI derives its scene resize limits from the root content.
            // Setting only NSWindow.contentMinSize can be overwritten by that
            // scene layout after the representable's asynchronous update.
            .frame(minWidth: MacMainWindowPolicy.minimumContentWidth,
                   minHeight: MacMainWindowPolicy.minimumContentHeight)
            .background {
                MacWindowChromeConfigurator()
                    .frame(width: 0, height: 0)
            }
        #else
        content
        #endif
    }
}

#if os(macOS)
private struct MacWindowChromeConfigurator: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        let view = NSView(frame: .zero)
        DispatchQueue.main.async {
            configure(window: view.window)
        }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        DispatchQueue.main.async {
            configure(window: nsView.window)
        }
    }

    private func configure(window: NSWindow?) {
        guard let window else { return }
        window.identifier = NSUserInterfaceItemIdentifier(MacMainWindowPolicy.identifier)
        window.styleMask.insert(.fullSizeContentView)
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(named: "grey-0", bundle: .main) ?? .black
        // Keep regular app windows usable at the requested compact viewport.
        // This is the content minimum; AppKit accounts for window chrome.
        window.contentMinSize = NSSize(width: MacMainWindowPolicy.minimumContentWidth,
                                       height: MacMainWindowPolicy.minimumContentHeight)
        // Product content includes selectable text and frameless editors. A
        // background window-drag region can consume their pointer gestures.
        window.isMovableByWindowBackground = false
    }
}
#endif

struct LaunchScreen: View {
    var body: some View {
        ZStack {
            Color.grey0.ignoresSafeArea()
            VStack(spacing: .spacing4) {
                Image("openmates-brand")
                    .renderingMode(.original)
                    .resizable()
                    .frame(width: 64, height: 64)
                    .clipShape(Circle())
                ProgressView()
                    .tint(.fontSecondary)
            }
        }
    }
}
