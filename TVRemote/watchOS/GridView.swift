import SwiftUI
import WatchKit

/// The whole app: nine buttons, and the crown.
struct GridView: View {
    @Environment(WatchController.self) private var controller
    @Environment(\.scenePhase) private var scenePhase

    @State private var crown = 0.0
    @FocusState private var crownFocused: Bool

    private let spacing: CGFloat = 4

    var body: some View {
        Grid(horizontalSpacing: spacing, verticalSpacing: spacing) {
            ForEach(0..<3, id: \.self) { row in
                GridRow {
                    ForEach(0..<3, id: \.self) { column in
                        if let button = controller.page[row * 3 + column] {
                            PadButtonView(button: button)
                        } else {
                            Color.clear
                        }
                    }
                }
            }
        }
        .padding(.horizontal, spacing)
        .ignoresSafeArea(edges: .bottom)
        .background(Theme.background)
        .overlay(alignment: .center) { messageBanner }
        .animation(.easeOut(duration: 0.15), value: controller.message)
        .focusable()
        .focused($crownFocused)
        // Whole clicks only, and far more of them than anyone will turn.
        .digitalCrownRotation(
            detent: $crown, from: -1_000_000, through: 1_000_000, by: 1,
            sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true
        )
        .digitalCrownAccessory(.hidden)
        .onChange(of: crown) { old, new in
            let clicks = Int((new - old).rounded())
            Task { await controller.turnCrown(by: clicks) }
        }
        .onChange(of: controller.failureCount) {
            WKInterfaceDevice.current().play(.failure)
        }
        .onAppear { crownFocused = true }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await controller.refresh()
                try? await Task.sleep(for: controller.pollInterval)
            }
        }
    }

    @ViewBuilder private var messageBanner: some View {
        if let message = controller.message {
            Text(message)
                .font(.footnote.weight(.semibold))
                .multilineTextAlignment(.center)
                .foregroundStyle(Theme.foreground)
                .padding(8)
                .background(Theme.surface.opacity(0.95), in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).stroke(Theme.destructive, lineWidth: 1) }
                .padding(.horizontal, 12)
                // Next must stay usable underneath.
                .allowsHitTesting(false)
                .transition(.opacity)
        }
    }
}
