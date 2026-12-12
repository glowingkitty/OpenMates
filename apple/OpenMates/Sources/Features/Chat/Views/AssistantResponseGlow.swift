// Web: frontend/packages/ui/src/components/ChatMessage.svelte
// CSS: .assistant-response-active::after; response-rainbow-flow
// Rendered reference: .runtime/followups123/web-reference362.json
// Tokens: ColorTokens.generated.swift (responseGlow*), SpacingTokens.generated.swift
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.streaming.progressive-presentation, chats.surface.semantic-parity

import SwiftUI

struct AssistantResponseGlow: View {
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @Environment(\.progressiveMarkdownReducedMotion) private var requestedReduceMotion
    /// 0...1 position of the moving band; animated once, never redrawn per frame.
    @State private var phase: CGFloat = 0
    private var reduceMotion: Bool { systemReduceMotion || requestedReduceMotion }
    private var colors: [Color] {
        [.responseGlowPink, .responseGlowAmber, .responseGlowGreen, .responseGlowBlue, .responseGlowPurple, .responseGlowPink]
    }

    var body: some View {
        // GPU gradient layers moved by an offset animation: the former Canvas was
        // redrawn on the CPU at 30 fps (CoreGraphics drawGradient in the
        // 0.36.0 CoreAnimation-commit hang reports).
        GeometryReader { proxy in
            let width = proxy.size.width * 2
            HStack(spacing: 0) {
                ForEach(0..<3, id: \.self) { _ in
                    LinearGradient(colors: colors, startPoint: .leading, endPoint: .trailing)
                        .frame(width: width)
                }
            }
            .offset(x: -width + width * phase)
        }
        .frame(height: .spacing8)
        .clipShape(UnevenRoundedRectangle(bottomLeadingRadius: .radius4, bottomTrailingRadius: .radius4))
        .blur(radius: 5)
        .opacity(0.7)
        .mask(LinearGradient(colors: [.clear, .grey100], startPoint: .top, endPoint: .bottom))
        .padding(.horizontal, .spacing5)
        .padding(.bottom, .spacing1 + 1)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { startMotion() }
        .onChange(of: reduceMotion) { _, _ in startMotion() }
    }

    private func startMotion() {
        guard !reduceMotion else {
            var still = Transaction(); still.disablesAnimations = true
            withTransaction(still) { phase = 0 }
            return
        }
        phase = 0
        withAnimation(.linear(duration: 3).repeatForever(autoreverses: false)) { phase = 1 }
    }
}
