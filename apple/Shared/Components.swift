import SwiftUI

/// The EN or FR mark on a drill line.
struct TrackTag: View {
    let track: TodayItem.Track
    var onPaper = false
    var size: CGFloat = SpeeTypeSize.label

    var body: some View {
        Text(track.tag)
            .font(SpeeFont.text(size, bold: true, relativeTo: .caption))
            .foregroundStyle(onPaper ? SpeeColor.ink : SpeeColor.text)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .overlay(RoundedRectangle(cornerRadius: SpeeRadius.tag).strokeBorder(onPaper ? SpeeColor.ink.opacity(0.35) : SpeeColor.line, lineWidth: 1.5))
            .accessibilityLabel(track.name)
    }
}

/// A line's status in words, with its dot and, once Bee has checked it, the verdict pill.
struct StatusLine: View {
    let status: TodayItem.Status
    var onPaper = false
    var size: CGFloat = SpeeTypeSize.label

    var body: some View {
        let look = StatusLook(status, onPaper: onPaper)
        HStack(spacing: 8) {
            switch look.dot {
            case .none: EmptyView()
            case .ring: Circle().strokeBorder(onPaper ? SpeeColor.beeOnLight : SpeeColor.bee, lineWidth: 2).frame(width: 10, height: 10)
            case .filled: Circle().fill(look.color).frame(width: 10, height: 10)
            }
            Text(look.words)
                .font(SpeeFont.text(size, relativeTo: .subheadline))
                .foregroundStyle(look.color)
            if let v = look.verdict {
                Text(v.text)
                    .font(SpeeFont.text(size, bold: true, relativeTo: .subheadline))
                    .foregroundStyle(v.ink)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(v.fill))
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Filled pill button, at least 44 pt tall.
struct PillButtonStyle: ButtonStyle {
    var fill: Color = SpeeColor.surface2
    var ink: Color = SpeeColor.text
    var height: CGFloat = SpeeSize.minTap

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(SpeeFont.text(SpeeTypeSize.body, bold: true))
            .foregroundStyle(ink)
            .padding(.horizontal, 18)
            .frame(minHeight: height)
            .frame(maxWidth: .infinity)
            .background(Capsule().fill(fill))
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}
