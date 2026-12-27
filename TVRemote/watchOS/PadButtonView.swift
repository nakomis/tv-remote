import SwiftUI
import WatchKit

/// One square of the grid. Arrows and volume repeat while held; the rest are plain buttons.
struct PadButtonView: View {
    let button: PadButton

    @Environment(WatchController.self) private var controller
    @Environment(\.scenePhase) private var scenePhase
    @State private var repeater = HoldRepeater()
    @State private var pressed = false

    private var enabled: Bool { controller.isEnabled(button) }
    private var power: WatchTV.Power? { controller.tv?.power }
    private var isMuted: Bool { controller.tv?.muted == true }

    var body: some View {
        Group {
            if button.repeats {
                face(pressed: pressed)
                    // Never "succeeds": it is only here to say when the finger
                    // lands and lifts, or slides away.
                    .onLongPressGesture(minimumDuration: .infinity, perform: {}, onPressingChanged: hold)
                    .accessibilityElement()
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { tap() }
            } else {
                Button(action: tap) { Color.clear }
                    .buttonStyle(FaceStyle { face(pressed: $0) })
            }
        }
        .accessibilityLabel(label)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.35)
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { hold(false) }
        }
        .onDisappear { hold(false) }
    }

    private func tap() {
        WKInterfaceDevice.current().play(.click)
        Task { await controller.tap(button) }
    }

    private func hold(_ down: Bool) {
        guard down != pressed else { return }
        pressed = down
        guard down else { return repeater.end() }
        WKInterfaceDevice.current().play(.click)
        repeater.begin { await controller.tap(button) }
    }

    // MARK: - Appearance

    private func face(pressed: Bool) -> some View {
        content
            .foregroundStyle(tint)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(background, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).stroke(border, lineWidth: 1) }
            .brightness(pressed ? 0.15 : 0)
            .contentShape(Rectangle())
    }

    @ViewBuilder private var content: some View {
        if let symbol {
            Image(systemName: symbol)
                .font(.title3.weight(.semibold))
                .symbolEffect(.pulse, isActive: button.id == "power" && power == .waking)
        } else {
            Text(button.title)
                .font(.headline)
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.6)
                .padding(2)
        }
    }

    private var symbol: String? {
        button.id == "mute" && isMuted ? "speaker.slash.fill" : button.symbol
    }

    private var label: String {
        button.id == "mute" && isMuted ? "Unmute" : button.title
    }

    private var tint: Color {
        switch button.id {
        case "ok": Theme.accent
        case "power": power == .off || power == nil ? Theme.mutedForeground : Theme.positive
        case "mute" where isMuted: Theme.destructive
        case "next": Theme.mutedForeground
        default: Theme.primary
        }
    }

    private var background: Color { button.id == "ok" ? Theme.accent.opacity(0.16) : Theme.raised }
    private var border: Color { button.id == "ok" ? Theme.accent.opacity(0.5) : Theme.border }
}

/// Lets a plain `Button` draw the same face, told whether it is pressed.
private struct FaceStyle<Face: View>: ButtonStyle {
    @ViewBuilder let face: (Bool) -> Face
    func makeBody(configuration: Configuration) -> some View { face(configuration.isPressed) }
}
