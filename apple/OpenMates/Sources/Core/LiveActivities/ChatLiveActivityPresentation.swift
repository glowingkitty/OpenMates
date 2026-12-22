#if os(iOS)
import AppIntents
import LucideIcons
import SwiftUI
import WidgetKit

@MainActor
enum ChatLiveActivityCopy {
    static func text(_ key: String) -> String {
        #if OPENMATES_WIDGET_EXTENSION
        WidgetStrings.text("live_activities.running." + key, languageKey: "widget_tasks_language")
        #else
        LocalizationManager.shared.text("live_activities.running." + key)
        #endif
    }
    static func count(_ key: String, _ value: Int) -> String {
        text(key).replacingOccurrences(of: "{count}", with: String(value))
    }
    static func phase(_ phase: ChatLiveActivityAttributes.Phase, skill: String? = nil) -> String {
        if phase == .skill, let skill {
            let key = "skill_" + skill
            if text(key) != "live_activities.running." + key { return text(key) }
        }
        return text(phase.rawValue)
    }
}

struct ChatLiveActivityCount: View {
    let state: ChatLiveActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: .spacing1) {
            Text(state.total, format: .number.notation(.compactName))
                .monospacedDigit()
                .font(.omSmall.weight(.bold))
                .lineLimit(1)
                .minimumScaleFactor(0.65)
            if state.waiting > 0 { Circle().fill(Color.warning).frame(width: 6, height: 6) }
        }
        .foregroundStyle(.white)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ChatLiveActivityCopy.count("count", state.total))
        .accessibilityValue(state.waiting > 0 ? ChatLiveActivityCopy.count("waiting_count", state.waiting) : "")
    }
}

struct ChatLiveActivityContent: View {
    @Environment(\.activityFamily) private var family
    let activityID: String
    let state: ChatLiveActivityAttributes.ContentState

    var body: some View {
        if family == .small {
            VStack(alignment: .leading, spacing: .spacing2) {
                HStack(spacing: .spacing2) {
                    Icon("mate", size: 16)
                    Text(ChatLiveActivityCopy.count("count", state.total))
                }
                if state.waiting > 0 {
                    Label(ChatLiveActivityCopy.count("waiting_count", state.waiting), systemImage: "circle.fill")
                        .foregroundStyle(Color.warning)
                }
            }
            .font(.omSmall)
            .padding(.spacing4)
        } else {
            ChatLiveActivityRows(activityID: activityID, state: state, limit: 3)
                .padding(.vertical, .spacing2)
                .padding(.horizontal, .spacing3)
        }
    }
}

struct ChatLiveActivityRows: View {
    let activityID: String
    let state: ChatLiveActivityAttributes.ContentState
    let limit: Int
    var fixture: [ChatLiveActivityLocalDetails]? = nil
    @Environment(\.isLuminanceReduced) private var dimmed

    var body: some View {
        let snapshot = ChatLiveActivityLocalSnapshot.load(activityID: activityID)
        VStack(spacing: .spacing1) {
            ForEach(Array(state.rows.prefix(limit).enumerated()), id: \.offset) { index, row in
                let details = fixture?.first(where: { $0.startedAt == row.startedAt }) ?? snapshot?.details(for: row.startedAt)
                ChatLiveActivityRow(
                    activityID: activityID, index: index, row: row, details: details,
                    confirmation: state.confirmation, dimmed: dimmed
                )
            }
            if state.total > limit {
                Button(intent: OpenChatLiveActivityIntent(activityID: activityID)) {
                    HStack(spacing: .spacing1) {
                        Spacer()
                        Text(ChatLiveActivityCopy.count("more", state.total - limit))
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                    }
                    .font(.omSmall.weight(.semibold))
                    .frame(height: 20)
                    .padding(.horizontal, .spacing4)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("running-chats-more")
            } else if let terminal = state.terminal {
                Text(ChatLiveActivityCopy.phase(terminal))
                    .font(.omP)
                    .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
            }
        }
    }
}

private struct ChatLiveActivityRow: View {
    let activityID: String
    let index: Int
    let row: ChatLiveActivityAttributes.Row
    let details: ChatLiveActivityLocalDetails?
    let confirmation: ChatLiveActivityAttributes.Confirmation?
    let dimmed: Bool

    var body: some View {
        let title = details?.title ?? ChatLiveActivityCopy.count("generic_chat", index + 1)
        let isArmed = confirmation?.matches(row, now: Date()) == true
        HStack(spacing: .spacing2) {
            categoryIcon
                .padding(.trailing, .spacing3)
            VStack(alignment: .leading, spacing: .spacing1) {
                Text(title)
                    .font(.omP.weight(.medium))
                    .lineLimit(1)
                    .privacySensitive(details?.title != nil)
                Text(isArmed ? ChatLiveActivityCopy.text("stop_again") : ChatLiveActivityCopy.phase(row.phase, skill: row.skill))
                    .font(.omSmall)
                    .fontWeight(row.phase == .waiting || isArmed ? .semibold : .regular)
                    .foregroundStyle(isArmed ? Color.error : Color.fontTertiary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !dimmed {
                Text(timerInterval: row.start...max(row.start, row.start.addingTimeInterval(7 * 24 * 3600)), countsDown: false)
                    .font(.omXs.monospacedDigit())
                    .lineLimit(1)
                    .foregroundStyle(Color.fontTertiary)
            }
            Button(intent: StopChatLiveActivityIntent(activityID: activityID, startedAt: row.startedAt)) {
                Icon("stop_processing", size: 28)
                    .foregroundStyle(Color.error)
                    .frame(width: 30, height: 30)
                    .background(isArmed ? Color.error.opacity(0.15) : Color.clear, in: Circle())
                    .overlay { if isArmed { Circle().strokeBorder(Color.error) } }
            }
            .buttonStyle(.plain)
            .disabled(details == nil)
            .accessibilityLabel(ChatLiveActivityCopy.text(isArmed ? "stop_again" : "stop"))
            .accessibilityIdentifier("running-chat-stop-\(index)")
            Button(intent: OpenChatLiveActivityIntent(activityID: activityID, startedAt: row.startedAt)) {
                Icon("visible", size: 18)
                    .foregroundStyle(.white)
                    .frame(width: 30, height: 30)
                    .background(Color.buttonPrimary, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(ChatLiveActivityCopy.text("open"))
            .accessibilityIdentifier("running-chat-open-\(index)")
        }
        .frame(height: 41)
        .padding(.leading, .spacing3)
        .padding(.trailing, .spacing2)
        .background(row.phase == .waiting ? Color.warning.opacity(0.13) : Color.clear, in: RoundedRectangle(cornerRadius: .radius5))
        .accessibilityIdentifier("running-chat-row-\(index)")
    }

    private var categoryIcon: some View {
        let category = details?.category
        let icon = details?.icon ?? category.map { CategoryMapping.lucideIconName(for: $0) } ?? "help-circle"
        return Circle()
            .fill(category.map { CategoryMapping.gradient(for: $0) } ?? LinearGradient(colors: [.grey40], startPoint: .top, endPoint: .bottom))
            .frame(width: 28, height: 28)
            .overlay {
                if let image = UIImage(lucideId: icon) ?? UIImage(lucideId: "help-circle") {
                    Image(uiImage: image).renderingMode(.template).resizable().scaledToFit()
                        .foregroundStyle(.white).frame(width: 16, height: 16)
                }
            }
            .overlay { Circle().strokeBorder(Color.grey0, lineWidth: 2) }
            .shadow(color: .black.opacity(0.1), radius: 2, x: 0, y: 2)
            .accessibilityHidden(true)
    }
}
#endif
