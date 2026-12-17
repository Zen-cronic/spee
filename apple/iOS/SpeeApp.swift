import SwiftUI

@main
struct SpeeApp: App {
    init() { SpeeFont.setUp() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .preferredColorScheme(.dark)
                .tint(SpeeColor.lime)
        }
    }
}

enum Tab: String, CaseIterable, Identifiable {
    case today = "Today", history = "Cue history", settings = "Settings"
    var id: String { rawValue }
}

struct RootView: View {
    @State private var tab: Tab = {
        #if DEBUG
        // Starts on another tab, for screenshots: -SpeeTab history|settings
        switch UserDefaults.standard.string(forKey: "SpeeTab") {
        case "history": return .history
        case "settings": return .settings
        default: break
        }
        #endif
        return .today
    }()

    var body: some View {
        ZStack {
            SpeeColor.bg.ignoresSafeArea()
            VStack(spacing: 0) {
                header
                TabPills(tab: $tab)
                    .padding(.horizontal, 16)
                    .padding(.top, 6)
                    .padding(.bottom, 4)
                switch tab {
                case .today: TodayView()
                case .history: HistoryView()
                case .settings: SettingsView()
                }
            }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            SpeeMark(size: 24)
            Text("Spee")
                .font(SpeeFont.display(19, relativeTo: .headline))
                .foregroundStyle(SpeeColor.text)
            Spacer()
        }
        .frame(minHeight: 44)
        .padding(.horizontal, 16)
    }
}

/// One pill group, the current tab a cream pill (as on the phone page and the TV).
struct TabPills: View {
    @Binding var tab: Tab

    var body: some View {
        HStack(spacing: 4) {
            ForEach(Tab.allCases) { t in
                Button { tab = t } label: {
                    Text(t.rawValue)
                        .font(SpeeFont.text(15, bold: tab == t))
                        .foregroundStyle(tab == t ? SpeeColor.ink : SpeeColor.dim)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, minHeight: SpeeSize.minTap)
                        .background(Capsule().fill(tab == t ? SpeeColor.paper : .clear))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(tab == t ? .isSelected : [])
            }
        }
        .padding(4)
        .background(Capsule().fill(SpeeColor.surface))
    }
}
