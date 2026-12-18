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

/// How a status reads on screen. One status field gives one marker and one label in one colour,
/// the same on every row, the cream card and the Watch. Bee blue words mean "checked by Bee"; the
/// marker gives the result (lime said it, coral try again).
struct StatusLook {
    enum Marker { case ring, filled }
    let marker: Marker
    let markerColor: Color
    let label: String
    let labelColor: Color

    init(_ status: TodayItem.Status, onPaper: Bool = false) {
        let bee = onPaper ? SpeeColor.beeOnLight : SpeeColor.bee
        let quiet = onPaper ? SpeeColor.inkDim : SpeeColor.dim
        switch status {
        case .todo:
            marker = .ring; markerColor = onPaper ? SpeeColor.inkDim : SpeeColor.faint
            label = "Not said yet"; labelColor = quiet
        case .waiting:
            marker = .ring; markerColor = bee
            label = "Said, waiting for Bee's check"; labelColor = quiet
        case .passed:
            marker = .filled; markerColor = SpeeColor.lime
            label = "Checked by Bee: said it"; labelColor = bee
        case .notYet:
            marker = .filled; markerColor = SpeeColor.coral
            label = "Checked by Bee: try again"; labelColor = bee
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
