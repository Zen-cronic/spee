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

/// A line's status: one marker and one label, from the one status field.
struct StatusLine: View {
    let status: TodayItem.Status
    var onPaper = false
    var size: CGFloat = SpeeTypeSize.label

    var body: some View {
        let look = StatusLook(status, onPaper: onPaper)
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            marker(look)
                .frame(width: 10, height: 10)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
            Text(look.label)
                .font(SpeeFont.text(size, relativeTo: .subheadline))
                .foregroundStyle(look.labelColor)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func marker(_ look: StatusLook) -> some View {
        switch look.marker {
        case .ring: Circle().strokeBorder(look.markerColor, lineWidth: 2)
        case .filled:
            Circle().fill(look.markerColor)
                .overlay(Circle().strokeBorder(onPaper ? SpeeColor.ink.opacity(0.5) : .clear, lineWidth: 1))
        }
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
