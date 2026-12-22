#if os(iOS)
import ActivityKit
import AppIntents
import LucideIcons
import SwiftUI
import WidgetKit

struct ChatLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ChatLiveActivityAttributes.self) { context in
            ChatLiveActivityContent(activityID: context.activityID, state: context.state)
                .activityBackgroundTint(.grey0)
                .activitySystemActionForegroundColor(.fontPrimary)
                .widgetURL(URL(string: "openmates://running-chats"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Icon("mate", size: 16).foregroundStyle(.white)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ChatLiveActivityCount(state: context.state)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    ChatLiveActivityRows(activityID: context.activityID, state: context.state, limit: 2)
                        .padding(.horizontal, .spacing2)
                        .environment(\.colorScheme, .dark)
                }
            } compactLeading: {
                Icon("mate", size: 16).foregroundStyle(.white)
            } compactTrailing: {
                ChatLiveActivityCount(state: context.state)
            } minimal: {
                ChatLiveActivityCount(state: context.state)
            }
            .widgetURL(URL(string: "openmates://running-chats"))
        }
        .supplementalActivityFamilies([.small, .medium])
    }
}

#endif
