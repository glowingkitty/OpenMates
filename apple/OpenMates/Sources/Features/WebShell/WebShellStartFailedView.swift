// The web interface with its start guard: when the page has not drawn anything
// within a few seconds, a simple native screen replaces the blank page (owner,
// 22 Dec, iPhone builds 126 and 127). It offers Reload, Reset cached app files
// (program files only: login, keys and unsent messages stay) and Report issue.
// A diagnostic report has already gone out automatically by then
// (WebShellStartGuard.swift).
//
// ─── Web source ─────────────────────────────────────────────────────
// None: this screen exists only because the web page could not draw. Layout
// follows the native Report issue page and the shared button styles.
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.never-blank-start

#if os(iOS)
import SwiftUI

/// The web shell plus, over it, the start failure screen when a start never drew.
struct WebShellGuardedHostView: View {
    @ObservedObject private var startGuard = WebShellController.shared.startGuard

    var body: some View {
        ZStack {
            WebShellHostView()
                .ignoresSafeArea()
            if startGuard.isFailed {
                WebShellStartFailedView()
                    .transition(.opacity)
            }
        }
    }
}

struct WebShellStartFailedView: View {
    @State private var resetting = false
    @State private var reportingIssue = false

    var body: some View {
        ZStack {
            Color.grey0.ignoresSafeArea()
            if reportingIssue {
                VStack(alignment: .leading, spacing: .spacing4) {
                    Button(AppStrings.back) { reportingIssue = false }
                        .buttonStyle(OMSecondaryButtonStyle())
                        .padding(.horizontal, .spacing8)
                        .accessibilityIdentifier("web-start-failed-report-back")
                    ReportIssueView(prefill: ReportIssuePrefill(title: AppStrings.webStartFailedTitle, category: "bug"))
                }
            } else {
                actions
            }
        }
        .accessibilityIdentifier("web-start-failed")
    }

    private var actions: some View {
        VStack(spacing: .spacing8) {
            Spacer()
            Image("openmates")
                .renderingMode(.original)
                .resizable()
                .frame(width: 60, height: 60)
                .accessibilityHidden(true)
            Text(AppStrings.webStartFailedTitle)
                .font(.omH3)
                .foregroundStyle(Color.fontPrimary)
                .multilineTextAlignment(.center)
            Text(AppStrings.webStartFailedBody)
                .font(.omSmall)
                .foregroundStyle(Color.fontSecondary)
                .multilineTextAlignment(.center)
            VStack(spacing: .spacing6) {
                Button(AppStrings.webStartFailedReload) {
                    WebShellController.shared.reloadAfterFailedStart()
                }
                .buttonStyle(OMPrimaryButtonStyle())
                .accessibilityIdentifier("web-start-failed-reload")

                Button(AppStrings.webStartFailedReset) {
                    resetting = true
                    Task { @MainActor in
                        await WebShellController.shared.resetCachedAppFilesAfterFailedStart()
                        resetting = false
                    }
                }
                .buttonStyle(OMSecondaryButtonStyle())
                .disabled(resetting)
                .accessibilityIdentifier("web-start-failed-reset")
                Text(AppStrings.webStartFailedResetNote)
                    .font(.omXs)
                    .foregroundStyle(Color.fontTertiary)
                    .multilineTextAlignment(.center)

                Button(AppStrings.reportIssue) { reportingIssue = true }
                    .buttonStyle(OMSecondaryButtonStyle())
                    .accessibilityIdentifier("web-start-failed-report")
            }
            .padding(.top, .spacing8)
            Spacer()
        }
        .padding(.horizontal, .spacing16)
        .frame(maxWidth: 420)
    }
}
#endif
