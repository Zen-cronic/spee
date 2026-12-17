import SwiftUI

/// The shared mark: your voice (lime) and its reflection checked by Bee (Bee blue), across a mirror bar.
/// Drawn from the same 24-unit paths as the phone page's header mark.
struct SpeeMark: View {
    var size: CGFloat = 24

    var body: some View {
        Canvas { ctx, canvas in
            let s = canvas.width / 24
            func rr(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> Path {
                Path(roundedRect: CGRect(x: x * s, y: y * s, width: w * s, height: h * s), cornerRadius: r * s)
            }
            // your bubble: rounded, square at the top-right where it meets the bar
            var you = Path()
            you.move(to: CGPoint(x: 4 * s, y: 5 * s))
            you.addLine(to: CGPoint(x: 5 * s, y: 5 * s))
            you.addArc(center: CGPoint(x: 5 * s, y: 9 * s), radius: 4 * s, startAngle: .degrees(-90), endAngle: .degrees(0), clockwise: false)
            you.addLine(to: CGPoint(x: 9 * s, y: 13 * s))
            you.addLine(to: CGPoint(x: 4 * s, y: 13 * s))
            you.addArc(center: CGPoint(x: 4 * s, y: 9 * s), radius: 4 * s, startAngle: .degrees(90), endAngle: .degrees(270), clockwise: false)
            you.closeSubpath()
            ctx.fill(you, with: .color(SpeeColor.lime))
            ctx.fill(rr(10, 4, 4, 15, 2), with: .color(SpeeColor.lime))
            // the reflection, checked by Bee
            var bee = Path()
            bee.move(to: CGPoint(x: 15 * s, y: 10 * s))
            bee.addLine(to: CGPoint(x: 20 * s, y: 10 * s))
            bee.addArc(center: CGPoint(x: 20 * s, y: 14 * s), radius: 4 * s, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
            bee.addLine(to: CGPoint(x: 19 * s, y: 18 * s))
            bee.addArc(center: CGPoint(x: 19 * s, y: 14 * s), radius: 4 * s, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
            bee.closeSubpath()
            ctx.fill(bee, with: .color(SpeeColor.bee))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
