import SwiftUI

/// One drill line for today, as the hub's GET /api/watch/today returns it:
/// {items:[{id, track:"en"|"fr", line, status}]}. `note` (where the line fits in the day) and
/// `meaning` (the English sense of a French line) are optional extras the screen shows when present.
struct TodayItem: Codable, Identifiable, Hashable, Sendable {
    enum Track: String, Codable, Sendable {
        case en, fr
        var tag: String { rawValue.uppercased() }
        var name: String { self == .en ? "English" : "French" }
        var voice: String { self == .en ? "en-CA" : "fr-CA" }
    }

    /// One field drives every status word, colour and pill, so they can never disagree.
    enum Status: String, Codable, Sendable {
        case todo, waiting, passed, notYet = "not_yet"
    }

    let id: String
    let track: Track
    let line: String
    let status: Status
    var note: String?
    var meaning: String?
}

struct TodayResponse: Codable, Sendable {
    let items: [TodayItem]
}

/// How a status reads on screen: the words, their colour and the verdict pill.
struct StatusLook {
    let words: String
    /// The same status in the fewest words, for the wrist.
    let short: String
    let color: Color
    let dot: Dot
    let verdict: (text: String, fill: Color, ink: Color)?

    enum Dot { case none, ring, filled }

    init(_ status: TodayItem.Status, onPaper: Bool = false) {
        switch status {
        case .todo:
            words = "Not said yet"
            short = "Not said yet"
            color = onPaper ? SpeeColor.inkDim : SpeeColor.dim
            dot = .none
            verdict = nil
        case .waiting:
            words = "Said, Bee checks it on the next sync"
            short = "Bee checks it next sync"
            color = onPaper ? SpeeColor.inkDim : SpeeColor.dim
            dot = .ring
            verdict = nil
        case .passed:
            words = "Checked by Bee"
            short = "by Bee"
            color = onPaper ? SpeeColor.beeOnLight : SpeeColor.bee
            dot = .filled
            verdict = ("Said it", SpeeColor.lime, SpeeColor.limeInk)
        case .notYet:
            words = "Checked by Bee"
            short = "by Bee"
            color = onPaper ? SpeeColor.beeOnLight : SpeeColor.bee
            dot = .filled
            verdict = ("Not yet", SpeeColor.coral, SpeeColor.coralInk)
        }
    }
}

enum SampleToday {
    static let items: [TodayItem] = [
        TodayItem(id: "en-1", track: .en, line: "Here's what changed since last week.", status: .todo,
                  note: "To open your part of the 10 am stand-up"),
        TodayItem(id: "fr-1", track: .fr, line: "Est-ce que vous pourriez répéter plus lentement ?", status: .waiting,
                  note: "In French class", meaning: "Could you say that again more slowly?"),
        TodayItem(id: "en-2", track: .en, line: "I'll send the updated numbers by 3 pm.", status: .passed,
                  note: "When someone asks for the figures"),
        TodayItem(id: "fr-2", track: .fr, line: "J'ai fini le rapport, je vous l'envoie cet après-midi.", status: .todo,
                  note: "At work, in French", meaning: "I finished the report, I'll send it to you this afternoon."),
        TodayItem(id: "en-3", track: .en, line: "Can we decide this by Friday?", status: .notYet,
                  note: "When a meeting runs long"),
    ]
}
