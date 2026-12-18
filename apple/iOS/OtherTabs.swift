import SwiftUI

/// Cue history: the live cues Spee sent to your Watch today, newest first.
struct HistoryView: View {
    struct Cue: Identifiable { let id = UUID(); let time: String; let track: TodayItem.Track; let text: String }
    let cues: [Cue] = [
        Cue(time: "11:40 am", track: .en, text: "Slow down. One point at a time."),
        Cue(time: "10:05 am", track: .en, text: "Drop the “like” and pause instead."),
        Cue(time: "8:30 am", track: .fr, text: "Stay in French. Say « je ne sais pas »."),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("Today's cues, word for word as they buzzed on your Watch.")
                    .font(SpeeFont.text(SpeeTypeSize.body))
                    .foregroundStyle(SpeeColor.dim)
                    .padding(.top, 10)
                VStack(spacing: 0) {
                    ForEach(Array(cues.enumerated()), id: \.element.id) { i, c in
                        if i > 0 { Rectangle().fill(SpeeColor.line).frame(height: 1) }
                        HStack(alignment: .top, spacing: 12) {
                            TrackTag(track: c.track)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(c.text).font(SpeeFont.text(SpeeTypeSize.body, bold: true)).foregroundStyle(SpeeColor.text)
                                Text(c.time).font(SpeeFont.text(SpeeTypeSize.label)).foregroundStyle(SpeeColor.dim)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 14)
                    }
                }
                .padding(.horizontal, SpeeSpace.l)
                .background(RoundedRectangle(cornerRadius: SpeeRadius.card).fill(SpeeColor.surface))
                .padding(.top, 14)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 40)
        }
    }
}

/// Settings: live coaching, cues per track, a one-hour pause, and the account.
struct SettingsView: View {
    @State private var live = true
    @State private var english = true
    @State private var french = true
    @State private var pausedUntil: Date?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                VStack(spacing: 0) {
                    row("Live coaching", "Spee sends nothing to your Watch while this is off.", $live)
                }
                .padding(.horizontal, SpeeSpace.l)
                .background(RoundedRectangle(cornerRadius: SpeeRadius.card).fill(SpeeColor.surface))
                .padding(.top, 14)

                Text("Cues by language")
                    .font(SpeeFont.text(SpeeTypeSize.label, bold: true))
                    .foregroundStyle(SpeeColor.dim)
                    .padding(.top, 22)
                    .padding(.bottom, 8)
                VStack(spacing: 0) {
                    row("English cues", "While you speak English at work.", $english)
                    Rectangle().fill(SpeeColor.line).frame(height: 1)
                    row("French cues", "While you speak French.", $french)
                }
                .padding(.horizontal, SpeeSpace.l)
                .background(RoundedRectangle(cornerRadius: SpeeRadius.card).fill(SpeeColor.surface))
                .disabled(!live)
                .opacity(live ? 1 : 0.5)
                if !live {
                    Text("Turn on live coaching to get these cues.")
                        .font(SpeeFont.text(SpeeTypeSize.label))
                        .foregroundStyle(SpeeColor.dim)
                        .padding(.top, 8)
                }

                Button(pausedUntil == nil ? "Pause cues for 1 hour" : "Resume cues now") {
                    pausedUntil = pausedUntil == nil ? Date().addingTimeInterval(3600) : nil
                }
                .buttonStyle(PillButtonStyle())
                .padding(.top, 16)
                if let until = pausedUntil {
                    Text("Cues are paused until \(until.formatted(date: .omitted, time: .shortened)).")
                        .font(SpeeFont.text(SpeeTypeSize.label))
                        .foregroundStyle(SpeeColor.dim)
                        .padding(.top, 8)
                }

                Text("Account")
                    .font(SpeeFont.text(SpeeTypeSize.label, bold: true))
                    .foregroundStyle(SpeeColor.dim)
                    .padding(.top, 24)
                Text("Signed in to Spee. Your Watch uses this account too.")
                    .font(SpeeFont.text(SpeeTypeSize.body))
                    .foregroundStyle(SpeeColor.text)
                    .padding(.top, 6)
                Button("Sign out") {}
                    .buttonStyle(PillButtonStyle(fill: .clear, ink: SpeeColor.text))
                    .overlay(Capsule().strokeBorder(SpeeColor.line, lineWidth: 2))
                    .padding(.top, 10)
                Text("Signing out stops every cue on your iPhone and Watch.")
                    .font(SpeeFont.text(SpeeTypeSize.label))
                    .foregroundStyle(SpeeColor.dim)
                    .padding(.top, 8)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 40)
        }
    }

    private func row(_ title: String, _ detail: String, _ on: Binding<Bool>) -> some View {
        Toggle(isOn: on) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(SpeeFont.text(17, bold: true)).foregroundStyle(SpeeColor.text)
                Text(detail).font(SpeeFont.text(SpeeTypeSize.label)).foregroundStyle(SpeeColor.dim)
            }
        }
        .tint(SpeeColor.lime)
        .padding(.vertical, 12)
    }
}
