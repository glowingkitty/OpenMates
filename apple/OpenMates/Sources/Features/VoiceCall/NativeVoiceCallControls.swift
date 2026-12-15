// Web source: frontend/packages/ui/src/components/voicecall/VoiceCallBar.svelte
// Computed reference: .runtime/followups123/web-voice-reference362.json (root).
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/voicecall/VoiceCallBar.svelte
//          frontend/packages/ui/src/components/voicecall/VoiceCallWaveform.svelte
//          frontend/packages/ui/src/components/enter_message/VoiceCallLiveTranscript.svelte
//          (.call-live-transcript: font-primary at 0.45 opacity, 0.6 when submitted,
//          new words fade in over 320ms; reduced motion: no animation)
// Logic:   frontend/packages/ui/src/services/voiceCall.ts (liveTranscript, cameraError,
//          endBecauseMicrophoneLost -> voicecall.ended_in_background)
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift, TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.chat.call-strip-layout, video-call.chat.fixed-binding,
// video-call.privacy.first-call-warning, video-call.chat.transcripts, video-call.audio.background-resume,
// video-call.video.input-and-output
// Source geometry only; actual Apple appearance/audio proof belongs to root.
#if !os(watchOS)
import AVFoundation
import SwiftUI

/// Install above the root navigation container. Changing destinations never
/// destroys the coordinator or ends its fixed-chat call.
struct NativeVoiceCallOverlay: View {
    @ObservedObject var coordinator: NativeVoiceCallAppCoordinator
    let returnToChat: (String) -> Void
    /// True while the bound chat renders the strip itself (beneath its header);
    /// the floating bottom copy is then omitted so controls are never duplicated.
    var stripHostedInChat = false
    var body: some View {
        ZStack {
            VStack {
                Spacer()
                if coordinator.showsStrip {
                    VStack(spacing: .spacing4) {
                        // Web renders this inside the composer; the composer is
                        // owned by the chat window, so the call surface shows it.
                        if let live = coordinator.state.liveTranscript, coordinator.isActive {
                            NativeVoiceCallLiveTranscriptView(transcript: live)
                        }
                        if let error = coordinator.integrationError ?? coordinator.state.error {
                            Text(AppStrings.nativeCallError(error)).font(.omSmall)
                                .accessibilityIdentifier("voice-call-error")
                        } else if let notice = coordinator.state.cameraNotice, coordinator.isActive {
                            Text(AppStrings.nativeCallCameraNotice(notice)).font(.omSmall)
                                .accessibilityIdentifier("voice-call-camera-error")
                        }
                        if let failure = coordinator.camera.error, coordinator.isActive {
                            Text(AppStrings.nativeCall(failure.rawValue)).font(.omSmall)
                                .accessibilityIdentifier("voice-call-camera-error")
                        }
                        NativeVoiceCallMediaStage(camera: coordinator.camera, media: coordinator.media)
                        if !stripHostedInChat {
                            NativeVoiceCallBar(coordinator: coordinator, returnToChat: returnToChat)
                        }
                    }
                    .padding(.horizontal, .spacing6).padding(.bottom, .spacing4)
                }
            }
            .accessibilityHidden(coordinator.consentRequestID != nil)
            if let id = coordinator.consentRequestID {
                Color.black.opacity(0.35).ignoresSafeArea()
                NativeVoiceCallConsentView {
                    coordinator.decideConsent(id: id, accepted: $0)
                }.padding(.spacing10)
            }
        }
        // No onDisappear hangup: this surface is navigation-persistent.
    }
}

extension NativeVoiceCallAppCoordinator {
    /// Same visibility rule the floating strip always used.
    var showsStrip: Bool {
        isActive || state.status == .failed || integrationError != nil || state.error == .endedInBackground
    }
}

struct NativeVoiceCallBar: View {
    @ObservedObject var coordinator: NativeVoiceCallAppCoordinator
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let returnToChat: (String) -> Void
    /// Fixed state (header scrolled out of view): adds More before Video and Close chat after Hang up.
    var pinned = false
    var onMore: (() -> Void)?
    var onCloseChat: (() -> Void)?
    private var showsMore: Bool { pinned && onMore != nil }
    private var showsCloseChat: Bool { pinned && onCloseChat != nil }
    private var status: String {
        if coordinator.state.status == .connecting { return AppStrings.nativeCall("connecting") }
        if coordinator.state.processing { return AppStrings.nativeCall("working") }
        if coordinator.state.muted { return AppStrings.nativeCall("muted") }
        if coordinator.state.inputIdle, !coordinator.state.inputListening, !coordinator.state.processing { return AppStrings.nativeCall("input_idle") }
        return AppStrings.nativeCall("live")
    }
    /// A capture device exists (web `hasCamera`); permission is asked when the button is used.
    private static var cameraAvailable: Bool { AVCaptureDevice.default(for: .video) != nil }
    /// Web `.voice-call-bar` is a `1fr auto 1fr` grid: video at left, duration and waveform
    /// centered, hang-up at right (≤700px: padding and gaps of spacing-4 / spacing-2).
    var body: some View {
        HStack(spacing: .spacing2) {
            HStack(spacing: .spacing2) {
                if showsMore {
                    control("more", label: AppStrings.nativeCall("more_actions"), id: "voice-call-more") { onMore?() }
                }
                NativeVoiceCallVideoButton(model: coordinator.camera, cameraAvailable: Self.cameraAvailable,
                                           live: coordinator.state.status == .live)
                #if os(iOS)
                // Owner-requested Apple addition (web has no screen share); it follows Video.
                if showsScreenShare {
                    NativeVoiceCallScreenShareButton(reader: coordinator.screenShare)
                }
                #endif
            }
            // Both edges share one width (the grid's equal `1fr` columns), so the center stays centered.
            .frame(width: edgeWidth, alignment: .leading)
            HStack(spacing: .spacing2) {
                Button {
                    if let id = coordinator.boundChatID { returnToChat(id) }
                } label: {
                    Text(coordinator.formattedDuration).font(.omH4.weight(.bold)).monospacedDigit()
                        .lineLimit(1).fixedSize().frame(minHeight: 44)
                        .opacity(coordinator.activityActive ? 1 : 0.48)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: coordinator.activityActive)
                }
                .buttonStyle(.plain).accessibilityLabel(AppStrings.nativeCall("return_to_chat"))
                .accessibilityIdentifier("voice-call-return")
                .layoutPriority(1)
                ZStack {
                    NativeVoiceCallMeter(levels: coordinator.meterLevels).accessibilityHidden(true)
                    control("recordaudio", label: AppStrings.nativeCall(coordinator.state.muted ? "unmute" : "mute"),
                            id: "voice-call-mute", muted: coordinator.state.muted) {
                        Task { await coordinator.setMuted(!coordinator.state.muted) }
                    }
                    .disabled(coordinator.state.status != .live)
                    .accessibilityValue(status)
                }
                // `.wave` width clamp(4rem, 28vw, 24rem): 28vw of the phone viewport.
                // Shrinks before the duration does when the edges need the room.
                .frame(minWidth: 40, maxWidth: waveWidth)
            }
            .padding(.spacing1)
            .frame(maxWidth: .infinity)
            HStack(spacing: .spacing2) {
                control("audiocall", label: AppStrings.nativeCall(coordinator.isActive ? "hangup" : "close"),
                        id: "voice-call-hangup", destructive: true) {
                    if coordinator.isActive { Task { await coordinator.hangup() } }
                    else { coordinator.dismissError() }
                }
                if showsCloseChat {
                    control("close", label: AppStrings.nativeCall("close_chat"), id: "voice-call-close-chat") { onCloseChat?() }
                }
            }
            .frame(width: edgeWidth, alignment: .trailing)
        }
        .foregroundStyle(.white).padding(.spacing4)
        .frame(maxWidth: 390).frame(minHeight: 68)
        .background(LinearGradient.primary)
        .clipShape(RoundedRectangle(cornerRadius: .radius6))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { barWidth = $0 }
        // Keeps the buttons' own identifiers: without it the bar's identifier replaces theirs.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voice-call-bar")
    }
    @State private var barWidth: CGFloat = 358
    /// Width of the wider edge: Video (+ Screen share on iOS while live) at left, Hang up at right.
    private var edgeWidth: CGFloat {
        var count = showsScreenShare ? 2 : 1
        if showsMore { count += 1 }
        // Both edges share one width so the duration and bars stay centered.
        count = max(count, showsCloseChat ? 2 : 1)
        return CGFloat(count) * 44 + CGFloat(count - 1) * .spacing2
    }
    /// iOS screen share while live. The pinned strip adds More and Close chat, which leaves
    /// no room for the duration at phone width, so there it shows only while a share runs
    /// (to stop it); the strip under the header always offers it.
    private var showsScreenShare: Bool {
        #if os(iOS)
        coordinator.state.status == .live && (!pinned || coordinator.screenShare.isBroadcasting)
        #else
        false
        #endif
    }
    /// The strip spans the phone viewport minus the 16pt side margins, so 28vw ≈ 0.28 × (bar + 32).
    private var waveWidth: CGFloat { min(384, max(64, 0.28 * (barWidth + 32))) }
    private func control(_ symbol: String, label: String, id: String, destructive: Bool = false, muted: Bool = false,
                         action: @escaping () -> Void) -> some View {
        Button(action: action) {
            ZStack {
                Icon(symbol, size: 28).rotationEffect(.degrees(destructive ? 135 : 0))
                    .foregroundStyle(destructive || muted ? Color.buttonPrimary : .white)
                if muted {
                    Capsule().fill(Color.buttonPrimary).frame(width: 24, height: 3)
                        .rotationEffect(.degrees(-45))
                }
            }
            // VoiceCallBar .round: 44px, 20% white, 28px web icon (its --shadow-md is undefined on web: no shadow).
            .frame(width: 44, height: 44).background(.white.opacity(0.2)).clipShape(Circle())
        }.buttonStyle(.plain).accessibilityLabel(label).accessibilityIdentifier(id)
    }
}

/// Display only: the user's in-progress utterance, never part of the draft.
struct NativeVoiceCallLiveTranscriptView: View {
    let transcript: NativeVoiceCallLiveTranscript
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        Text(transcript.text.trimmingCharacters(in: .whitespacesAndNewlines))
            .font(.omP).foregroundStyle(Color.fontPrimary)
            .opacity(transcript.submitted ? 0.6 : 0.45)
            .frame(maxWidth: 390, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.32), value: transcript.text)
            .allowsHitTesting(false)
            .accessibilityIdentifier("voice-call-live-transcript")
            .accessibilityAddTraits(.updatesFrequently)
    }
}

/// Web `VoiceCallWaveform`: 48 bars interpolated from the RMS bins, each at least 8% of the
/// 2rem height; at phone width every second bar is hidden (24 visible). Silence is a flat baseline.
private struct NativeVoiceCallMeter: View {
    let levels: [Float]
    private static let barCount = 48
    private var bars: [CGFloat] {
        let last = max(0, levels.count - 1)
        return (0..<Self.barCount).compactMap { index in
            guard index % 2 == 0 else { return nil }  // `span:nth-child(2n) { display:none }` at ≤700px
            let position = Double(index) / Double(Self.barCount - 1) * Double(last)
            let first = Int(position.rounded(.down)), next = Int(position.rounded(.up))
            let a = levels.indices.contains(first) ? Double(levels[first]) : 0
            let b = levels.indices.contains(next) ? Double(levels[next]) : 0
            let level = a * (1 - position + Double(first)) + b * (position - Double(first))
            return CGFloat(max(0, min(1, level.isFinite ? level : 0)))
        }
    }
    var body: some View {
        HStack(alignment: .center, spacing: .spacing1) {
            ForEach(Array(bars.enumerated()), id: \.offset) { _, level in
                Capsule().fill(.white).frame(maxWidth: .infinity).frame(height: max(0.08, level) * 32)
            }
        }
        .frame(height: 32)
    }
}

struct NativeVoiceCallConsentView: View {
    let decide: (Bool) -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: .spacing8) {
            Text(AppStrings.nativeCall("privacy_title")).font(.omH3.weight(.semibold))
            Text(AppStrings.nativeCall("privacy_description")).font(.omP)
            Text(AppStrings.nativeCall("pricing_explanation")).font(.omSmall).foregroundStyle(Color.fontSecondary)
            Link(AppStrings.nativeCall("privacy_terms"),
                 destination: ServerProfile.current().webBaseURL.appendingPathComponent("legal/privacy"))
                .buttonStyle(.plain).foregroundStyle(Color.settingsPrimaryStart)
                .frame(minHeight: 44).accessibilityIdentifier("voice-call-consent-terms")
            HStack(spacing: .spacing6) {
                Button(AppStrings.cancel) { decide(false) }.frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("voice-call-consent-cancel")
                Button(AppStrings.nativeCall("privacy_continue")) { decide(true) }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("voice-call-consent-continue")
            }.buttonStyle(OMSettingsButtonStyle())
        }
        .padding(.spacing10).frame(maxWidth: 440)
        .background(Color.grey10).clipShape(RoundedRectangle(cornerRadius: .radius7))
        .overlay(RoundedRectangle(cornerRadius: .radius7).stroke(Color.grey25, lineWidth: 1))
        .accessibilityElement(children: .contain).accessibilityIdentifier("voice-call-consent")
    }
}
#endif

/// Chat-hosted call strip: sits beneath the chat header at rest and stays fixed at the
/// top of the chat viewport once the header scrolls away (`video-call.chat.call-strip-layout`).
/// In-flow instance (`hosts`) keeps its slot as a placeholder while pinned so content never jumps.
struct NativeVoiceCallChatStrip: View {
    @ObservedObject var runtime: NativeVoiceCallRootRuntime
    let chatID: String
    let pinned: Bool
    let hosts: Bool
    let onMore: () -> Void
    let onCloseChat: () -> Void
    var body: some View {
        if let coordinator = runtime.coordinator, coordinator.boundChatID == chatID, coordinator.showsStrip {
            NativeVoiceCallChatStripBody(coordinator: coordinator, presentation: runtime.presentation, chatID: chatID,
                pinned: pinned, hosts: hosts, onMore: onMore, onCloseChat: onCloseChat)
        }
    }
}

struct NativeVoiceCallChatStripBody: View {
    @ObservedObject var coordinator: NativeVoiceCallAppCoordinator
    @ObservedObject var presentation: NativeVoiceCallRootPresentation
    let chatID: String
    let pinned: Bool
    let hosts: Bool
    let onMore: () -> Void
    let onCloseChat: () -> Void
    var body: some View {
        Group {
            if hosts && pinned {
                Color.clear.frame(height: 68)
            } else {
                NativeVoiceCallBar(coordinator: coordinator, returnToChat: { _ in }, pinned: pinned,
                    onMore: onMore, onCloseChat: onCloseChat)
                    .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, .spacing4).padding(.vertical, .spacing2)
        .onAppear { if hosts { presentation.stripHostedChatID = chatID } }
        .onDisappear { if hosts, presentation.stripHostedChatID == chatID { presentation.stripHostedChatID = nil } }
    }
}
