// Custom font registration for Lexend Deca static weights.
// Call registerFonts() at app launch to ensure the custom font is available.
// The font files must be in the app bundle and listed in Info.plist UIAppFonts.

import SwiftUI
import CoreText

enum FontRegistration {
    nonisolated(unsafe) static var isRegistered = false
    static let mediumPostScriptName = "LexendDeca-Medium"

    private static let fontFiles = [
        "LexendDeca-Light",
        "LexendDeca-Regular",
        "LexendDeca-Medium",
        "LexendDeca-SemiBold",
        "LexendDeca-Bold",
        "LexendDeca-ExtraBold",
    ]

    static func registerFonts() {
        guard !isRegistered else { return }
        var registeredAnyFont = false

        for fontName in fontFiles {
            // iOS and watchOS already register these through UIAppFonts. A
            // second registration fails, and CoreText then builds a localized
            // error by scanning every loaded bundle: seconds of main-thread
            // time at launch (about 20 s on a busy CI simulator). Skip fonts
            // the process can already resolve.
            if isAvailable(postScriptName: fontName) {
                registeredAnyFont = true
                continue
            }
            guard let url = Bundle.main.url(forResource: fontName, withExtension: "ttf", subdirectory: "Fonts")
                ?? Bundle.main.url(forResource: fontName, withExtension: "ttf") else {
                print("[Font] Font file not found: \(fontName) — using system font fallback")
                continue
            }
            registeredAnyFont = true

            var error: Unmanaged<CFError>?
            if !CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error) {
                if let error = error?.takeRetainedValue() {
                    print("[Font] Registration failed for \(fontName): \(error)")
                }
            }
        }

        isRegistered = registeredAnyFont
    }

    /// CoreText substitutes a fallback face for an unknown name, so compare
    /// the resolved PostScript name instead of checking for nil.
    static func isAvailable(postScriptName: String) -> Bool {
        let font = CTFontCreateWithName(postScriptName as CFString, 12, nil)
        return CTFontCopyPostScriptName(font) as String == postScriptName
    }

    /// The family name used by the custom-font lookup; matches the font's nameID=1.
    static var fontFamily: String {
        isRegistered ? "Lexend Deca" : "SF Pro"
    }
}
