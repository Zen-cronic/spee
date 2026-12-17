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
            ForEach(items) { item in
                NavigationLink(value: item) {
                    VStack(alignment: .leading, spacing: 4) {
                        TrackTag(track: item.track, size: SpeeTypeSize.watchLabel)
                        Text(item.line)
                            .font(SpeeFont.text(SpeeTypeSize.watchBody, bold: true, relativeTo: .body))
                            .foregroundStyle(SpeeColor.text)
                            .lineLimit(3)
                        WatchStatus(status: item.status)
                    }
                    .padding(.vertical, 6)
                }
                .listRowBackground(RoundedRectangle(cornerRadius: SpeeRadius.inner).fill(SpeeColor.surface))
            }
        }
        .navigationTitle("Today")
        .navigationDestination(for: TodayItem.self) { WatchLineView(item: $0) }
        .containerBackground(SpeeColor.bg, for: .navigation)
    }
}

/// The status in a few words for the wrist, from the same status field as the iPhone.
struct WatchStatus: View {
    let status: TodayItem.Status

    var body: some View {
        let look = StatusLook(status)
        HStack(spacing: 6) {
            if let v = look.verdict {
                Text(v.text)
                    .font(SpeeFont.text(SpeeTypeSize.watchLabel, bold: true, relativeTo: .footnote))
                    .foregroundStyle(v.ink)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 1)
                    .background(Capsule().fill(v.fill))
                Text(look.short)
                    .font(SpeeFont.text(SpeeTypeSize.watchLabel, relativeTo: .footnote))
                    .foregroundStyle(look.color)
            } else {
                Text(look.short)
                    .font(SpeeFont.text(SpeeTypeSize.watchLabel, relativeTo: .footnote))
                    .foregroundStyle(SpeeColor.dim)
            }
        }
    }
}

/// One line, large, on the cream card, with a button to hear it.
struct WatchLineView: View {
    let item: TodayItem
    @StateObject private var speaker = Speaker()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    TrackTag(track: item.track, onPaper: true, size: SpeeTypeSize.watchLabel)
                    Text(item.track.name)
                        .font(SpeeFont.text(SpeeTypeSize.watchLabel, bold: true, relativeTo: .footnote))
                        .foregroundStyle(SpeeColor.inkDim)
                }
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
            WatchStatus(status: item.status)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 6)
        }
        .containerBackground(SpeeColor.bg, for: .navigation)
    }
}
