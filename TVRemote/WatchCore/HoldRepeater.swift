import Foundation

/// Repeats an action while a button is held.
///
/// Each repeat waits for the one before, so a slow network slows the repeating
/// rather than building up presses that carry on after the finger has lifted.
@MainActor
final class HoldRepeater {
    private let delay: Duration
    private let interval: Duration
    /// Identifies the current hold. A finished hold's loop sees it has changed.
    private var current: UUID?

    init(delay: Duration = .milliseconds(400), interval: Duration = .milliseconds(140)) {
        self.delay = delay
        self.interval = interval
    }

    /// Runs `action` now, then repeatedly until `end()` or until it returns false.
    func begin(_ action: @escaping @MainActor () async -> Bool) {
        let hold = UUID()
        current = hold
        Task {
            var due = ContinuousClock.now + delay
            // The first press always goes, however brief the touch.
            while await action() {
                // Not cancelled by `end()`: that would abort a press already on its way.
                try? await Task.sleep(until: due, clock: .continuous)
                guard current == hold else { return }
                due = ContinuousClock.now + interval
            }
        }
    }

    func end() {
        current = nil
    }
}
