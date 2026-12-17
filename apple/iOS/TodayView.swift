import SwiftUI

/// Today: the next line to say on the cream card, then the rest of today's English and French lines.
/// Bee's transcript grades each line on its next sync. The app only shows the result.
struct TodayView: View {
    var items: [TodayItem] = SampleToday.items
    @State private var selectedID: String?
    @StateObject private var speaker = Speaker()

    private var current: TodayItem? {
        if let id = selectedID, let hit = items.first(where: { $0.id == id }) { return hit }
        return items.first(where: { $0.status == .todo }) ?? items.first
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("Today")
                    .font(SpeeFont.display(SpeeTypeSize.title, relativeTo: .largeTitle))
                    .foregroundStyle(SpeeColor.text)
                    .padding(.top, 12)
                Text("Say these lines out loud in your day, with Bee on. Bee checks each one on its next sync.")
                    .font(SpeeFont.text(SpeeTypeSize.body))
                    .foregroundStyle(SpeeColor.dim)
                    .padding(.top, 6)
                    .fixedSize(horizontal: false, vertical: true)

                if let item = current {
                    LineCard(item: item) { speaker.say(item) }
                        .padding(.top, 16)
                }

                Text("Your other lines today")
                    .font(SpeeFont.text(SpeeTypeSize.label, bold: true, relativeTo: .subheadline))
                    .foregroundStyle(SpeeColor.dim)
                    .padding(.top, 22)
                    .padding(.bottom, 8)

                VStack(spacing: 0) {
                    ForEach(Array(items.filter { $0.id != current?.id }.enumerated()), id: \.element.id) { i, item in
                        if i > 0 { Rectangle().fill(SpeeColor.line).frame(height: 1) }
                        LineRow(item: item) { selectedID = item.id }
                    }
                }
                .padding(.horizontal, SpeeSpace.l)
                .background(RoundedRectangle(cornerRadius: SpeeRadius.card).fill(SpeeColor.surface))
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 40)
        }
        .scrollIndicators(.hidden)
    }
}

/// The cream card: the one line to say, where it fits, its status and one action.
struct LineCard: View {
    let item: TodayItem
    let hear: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                TrackTag(track: item.track, onPaper: true)
                Text("Next line to say, in \(item.track.name)")
                    .font(SpeeFont.text(SpeeTypeSize.label, bold: true, relativeTo: .subheadline))
                    .foregroundStyle(SpeeColor.inkDim)
            }
            Text(item.line)
                .font(SpeeFont.display(SpeeTypeSize.cardLine))
                .foregroundStyle(SpeeColor.ink)
                .padding(.top, 12)
                .fixedSize(horizontal: false, vertical: true)
            if let meaning = item.meaning {
                Text("Means: \(meaning)")
                    .font(SpeeFont.text(SpeeTypeSize.body))
                    .foregroundStyle(SpeeColor.inkDim)
                    .padding(.top, 6)
            }
            if let note = item.note {
                Text(note)
                    .font(SpeeFont.text(SpeeTypeSize.body, bold: true))
                    .foregroundStyle(SpeeColor.ink)
                    .padding(.top, 10)
            }
            StatusLine(status: item.status, onPaper: true)
                .padding(.top, 10)
            Button(action: hear) {
                Label("Hear it first", systemImage: "speaker.wave.2.fill")
            }
            .buttonStyle(PillButtonStyle(fill: SpeeColor.ink, ink: SpeeColor.lime, height: SpeeSize.bigButton))
            .padding(.top, 16)
        }
        .padding(SpeeSpace.l)
        .padding(.top, SpeeSize.cardTopEdge)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            ZStack(alignment: .top) {
                SpeeColor.paper
                SpeeColor.lime.frame(height: SpeeSize.cardTopEdge)
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: SpeeRadius.card))
    }
}

/// One of today's other lines. Tapping it puts it on the cream card.
struct LineRow: View {
    let item: TodayItem
    let select: () -> Void

    var body: some View {
        Button(action: select) {
            HStack(alignment: .top, spacing: 12) {
                TrackTag(track: item.track)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.line)
                        .font(SpeeFont.text(SpeeTypeSize.body, bold: true))
                        .foregroundStyle(SpeeColor.text)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    StatusLine(status: item.status)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 14)
            .frame(minHeight: SpeeSize.minTap)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows this line on the card")
    }
}
