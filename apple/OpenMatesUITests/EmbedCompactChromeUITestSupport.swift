// EmbedCompactChromeUITestSupport — reaches fullscreen embed actions in both
// header styles. Content embeds keep their actions in the compact bar's More
// menu (web EmbedTopBar `compactMoreOnly`); app skill embeds show them directly.

import XCTest

extension XCUIApplication {
    /// The fullscreen action button with `identifier`, opening the compact
    /// bar's More menu first when the action lives there.
    func embedAction(_ identifier: String, timeout: TimeInterval = 5) -> XCUIElement {
        let action = buttons[identifier].firstMatch
        let more = buttons["embed-more-button"].firstMatch
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if action.exists && action.isHittable { return action }
            if more.exists && more.isHittable {
                if (more.value as? String) != "expanded" { more.tap() }
                _ = action.waitForExistence(timeout: 1)
                return action
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return action
    }

    /// Fullscreen content scrolls under the sticky follow-up composer; scroll
    /// an element into view before tapping it, as a user would.
    func scrolledIntoFullscreenView(_ element: XCUIElement, maxSwipes: Int = 4) -> XCUIElement {
        let scroll = descendants(matching: .any)["embed-fullscreen-scroll"].firstMatch
        var swipes = 0
        while !(element.exists && element.isHittable) && swipes < maxSwipes && scroll.exists {
            scroll.swipeUp(velocity: .slow)
            swipes += 1
        }
        return element
    }
}
