import SwiftUI
import CoreText

/// The one font token. Every view asks this for its type: Radio Canada Big for headings and the
/// line to say, Inclusive Sans for text (design/tokens.json `font`, bundled from apple/Fonts).
enum SpeeFont {
    nonisolated(unsafe) private static var displayName = "RadioCanadaBig-Bold"
    nonisolated(unsafe) private static var textName = "InclusiveSans-Regular"
    nonisolated(unsafe) private static var textBoldName = "InclusiveSans-Bold"

    /// Registers the bundled faces and reads their real PostScript names.
    static func setUp() {
        if let n = register(SpeeFontFiles.display) { displayName = n }
        if let n = register(SpeeFontFiles.text) { textName = n }
        if let n = register(SpeeFontFiles.textBold) { textBoldName = n }
    }

    private static func register(_ file: String) -> String? {
        let parts = file.split(separator: ".")
        guard parts.count == 2,
              let url = Bundle.main.url(forResource: String(parts[0]), withExtension: String(parts[1])),
              let provider = CGDataProvider(url: url as CFURL), let cg = CGFont(provider) else { return nil }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        return cg.postScriptName as String?
    }

    /// Headings, the line to say, the wordmark.
    static func display(_ size: CGFloat, relativeTo style: Font.TextStyle = .title) -> Font {
        .custom(displayName, size: size, relativeTo: style)
    }

    /// Body text, labels and buttons.
    static func text(_ size: CGFloat, bold: Bool = false, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(bold ? textBoldName : textName, size: size, relativeTo: style)
    }
}
