import SwiftUI

@main
struct SpeeWatchApp: App {
    init() { SpeeFont.setUp() }

    var body: some Scene {
        WindowGroup {
            WatchRoot()
                .tint(SpeeColor.lime)
        }
    }
}

struct WatchRoot: View {
    @State private var path: [TodayItem] = {
        #if DEBUG
        // Opens one line directly, for screenshots: SPEE_OPEN_LINE=<item id>
        if let id = ProcessInfo.processInfo.environment["SPEE_OPEN_LINE"],
           let item = SampleToday.items.first(where: { $0.id == id }) { return [item] }
        #endif
        return []
    }()

    var body: some View {
        NavigationStack(path: $path) { WatchTodayView() }
    }
}

/// Today on the wrist: each line marked EN or FR with its status. Tap one to see it large.
struct WatchTodayView: View {
    var items: [TodayItem] = SampleToday.items

    var body: some View {
        List {
            Text("Today")
                .font(SpeeFont.display(22, relativeTo: .headline))
                .foregroundStyle(SpeeColor.text)
                .accessibilityAddTraits(.isHeader)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 2, trailing: 4))
            ForEach(items) { item in
                NavigationLink(value: item) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(item.line)
                            .font(SpeeFont.text(SpeeTypeSize.watchBody, bold: true, relativeTo: .body))
                            .foregroundStyle(SpeeColor.text)
                            .lineLimit(3)
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            TrackTag(track: item.track, size: 11)
                            StatusLine(status: item.status, size: SpeeTypeSize.watchLabel)
                        }
                    }
                    .padding(.vertical, 6)
                }
                .listRowBackground(RoundedRectangle(cornerRadius: SpeeRadius.inner).fill(SpeeColor.surface))
            }
        }
        .navigationDestination(for: TodayItem.self) { WatchLineView(item: $0) }
        .containerBackground(SpeeColor.bg, for: .navigation)
    }
}

/// One line, large, on the cream card, with a button to hear it.
struct WatchLineView: View {
    let item: TodayItem
    @StateObject private var speaker = Speaker()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                TrackTag(track: item.track, onPaper: true, size: SpeeTypeSize.watchLabel)
                Text(item.line)
                    .font(SpeeFont.display(SpeeTypeSize.watchLine, relativeTo: .title3))
                    .foregroundStyle(SpeeColor.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let m = item.meaning {
                    Text(m)
                        .font(SpeeFont.text(SpeeTypeSize.watchLabel, relativeTo: .footnote))
                        .foregroundStyle(SpeeColor.inkDim)
                }
                Button { speaker.say(item) } label: {
                    Label("Hear it", systemImage: "speaker.wave.2.fill")
                }
                .buttonStyle(PillButtonStyle(fill: SpeeColor.ink, ink: SpeeColor.lime))
                .padding(.top, 4)
            }
            .padding(12)
            .padding(.top, 4)
            .background(
                ZStack(alignment: .top) {
                    SpeeColor.paper
                    SpeeColor.lime.frame(height: 5)
                }
            )
            .clipShape(RoundedRectangle(cornerRadius: SpeeRadius.inner))
            StatusLine(status: item.status, size: SpeeTypeSize.watchLabel)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 6)
        }
        .containerBackground(SpeeColor.bg, for: .navigation)
    }
}
