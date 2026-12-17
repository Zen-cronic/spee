import AVFoundation

/// Reads a line aloud so you can hear it before you say it. It never listens and never grades:
/// Bee's transcript grades every line on the next sync.
@MainActor
final class Speaker: ObservableObject {
    private let synth = AVSpeechSynthesizer()

    func say(_ item: TodayItem) {
        synth.stopSpeaking(at: .immediate)
        let u = AVSpeechUtterance(string: item.line)
        u.voice = AVSpeechSynthesisVoice(language: item.track.voice)
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 0.9
        synth.speak(u)
    }
}
