import SwiftUI
import CoreText

/// The one font token. Every view asks this for its type, so the font pick changes one place.
///
/// Until the pick (design/tokens.json `font.picked` is null) the app uses the platform face as a
/// placeholder. In a Debug build on the simulator, `SPEE_FONT_OPTION` (a, b or c) and `SPEE_FONT_DIR`
/// (apple/FontCandidates) load an option from disk for the font sheet, so nothing unpicked is bundled.
enum SpeeFont {
    nonisolated(unsafe) private static var displayName: String?
    nonisolated(unsafe) private static var textName: String?
    nonisolated(unsafe) private static var textBoldName: String?

    static func setUp() {
        let env = ProcessInfo.processInfo.environment
        var option = SpeeFontOptions.picked
        var dir = Bundle.main.resourceURL?.appendingPathComponent("Fonts")
        #if DEBUG
        if let o = env["SPEE_FONT_OPTION"], !o.isEmpty { option = o }
        if let d = env["SPEE_FONT_DIR"], let o = option { dir = URL(fileURLWithPath: d).appendingPathComponent(o) }
        #endif
        guard let o = option, let face = SpeeFontOptions.files[o], let dir else { return }
        displayName = register(dir.appendingPathComponent(face.display))
        textName = register(dir.appendingPathComponent(face.text))
        textBoldName = register(dir.appendingPathComponent(face.textBold))
    }

    private static func register(_ url: URL) -> String? {
        guard let provider = CGDataProvider(url: url as CFURL), let cg = CGFont(provider) else { return nil }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        return cg.postScriptName as String?
    }

    /// Headings, the line to say, the wordmark.
    static func display(_ size: CGFloat, relativeTo style: Font.TextStyle = .title) -> Font {
        if let n = displayName { return .custom(n, size: size, relativeTo: style) }
        return .system(size: size, weight: .bold) // placeholder until the font pick
    }

    /// Body text, labels and buttons.
    static func text(_ size: CGFloat, bold: Bool = false, relativeTo style: Font.TextStyle = .body) -> Font {
        if let n = bold ? textBoldName : textName { return .custom(n, size: size, relativeTo: style) }
        return .system(size: size, weight: bold ? .semibold : .regular) // placeholder until the font pick
    }
}
