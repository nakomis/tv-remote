import Foundation
import Observation

/// What the watch knows about the TV, and the one route by which it presses buttons.
@Observable
@MainActor
final class WatchController {
    private(set) var tv: WatchTV?
    private(set) var pageIndex = 0
    /// Goes up with each failed press, so the view can buzz.
    private(set) var failureCount = 0

    /// A failed press is news for a moment. A lost connection matters until it is back.
    var message: String? { pressMessage ?? connectionMessage }
    private var pressMessage: String?
    private var connectionMessage: String?

    private let service: any TVService
    private let refreshDelay: Duration
    private let messageDuration: Duration

    /// Whether a press is on its way, and those waiting their turn behind it.
    @ObservationIgnored private var sending = false
    @ObservationIgnored private var queue: [CheckedContinuation<Bool, Never>] = []
    /// Crown clicks not yet sent. Positive is up.
    @ObservationIgnored private var clicks = 0
    @ObservationIgnored private var crownTask: Task<Void, Never>?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    /// Counts refreshes, and which of them last had its answer used.
    @ObservationIgnored private var refreshesStarted = 0
    @ObservationIgnored private var newestAnswer = 0
    @ObservationIgnored private var messageTask: Task<Void, Never>?

    private static let mostClicksWaiting = 3
    /// These change nothing the watch displays.
    private static let navigation: Set = ["up", "down", "left", "right", "ok", "home", "back", "exit"]

    init(
        service: any TVService,
        refreshDelay: Duration = .milliseconds(300),
        messageDuration: Duration = .seconds(2)
    ) {
        self.service = service
        self.refreshDelay = refreshDelay
        self.messageDuration = messageDuration
    }

    var page: [PadButton?] { PadPages.all[pageIndex] }

    var pollInterval: Duration {
        // Often just the watch's Wi-Fi still joining as the app opens.
        if tv == nil || connectionMessage != nil { return .seconds(1) }
        return tv?.power == .waking ? .seconds(2) : .seconds(5)
    }

    func isEnabled(_ button: PadButton) -> Bool {
        switch button.action {
        case .nextPage: true
        case .press("power"): tv != nil
        case .press: tv?.power == .on
        }
    }

    // MARK: - Pressing

    /// - Returns: false if the press failed or never went.
    @discardableResult
    func tap(_ button: PadButton) async -> Bool {
        guard isEnabled(button) else { return false }
        switch button.action {
        case .nextPage:
            clicks = 0
            pageIndex = (pageIndex + 1) % PadPages.all.count
            return true
        case .press(let name):
            return await press(name)
        }
    }

    /// Presses the top or bottom middle button once per click. Returns when
    /// every click has been sent or dropped.
    func turnCrown(by turned: Int) async {
        guard turned != 0, tv?.power == .on else { return }
        if clicks.signum() == -turned.signum() { clicks = 0 }
        clicks = min(max(clicks + turned, -Self.mostClicksWaiting), Self.mostClicksWaiting)

        if crownTask == nil {
            crownTask = Task {
                while clicks != 0 {
                    let slot = clicks > 0 ? PadPages.topMiddle : PadPages.bottomMiddle
                    clicks -= clicks.signum()
                    guard let button = page[slot], await tap(button) else {
                        clicks = 0
                        break
                    }
                }
                crownTask = nil
            }
        }
        await crownTask?.value
    }

    /// Sends presses one at a time, in the order they were made.
    private func press(_ name: String) async -> Bool {
        guard let tv else { return false }
        if sending {
            guard await withCheckedContinuation({ queue.append($0) }) else { return false }
        }
        sending = true
        do {
            try await service.press(name, on: tv.id)
        } catch {
            // Sent late, the rest would be surprises.
            let waiting = queue
            queue = []
            clicks = 0
            sending = false
            waiting.forEach { $0.resume(returning: false) }
            failed(error)
            return false
        }
        connectionMessage = nil
        // `sending` stays true while the turn passes on, so nobody can cut in.
        if queue.isEmpty { sending = false } else { queue.removeFirst().resume(returning: true) }
        if !Self.navigation.contains(name) { refreshSoon() }
        return true
    }

    private func failed(_ error: Error) {
        failureCount += 1
        let reason = error as? ServiceError ?? .failed
        pressMessage = reason.message
        messageTask?.cancel()
        messageTask = Task {
            try? await Task.sleep(for: messageDuration)
            if !Task.isCancelled { pressMessage = nil }
        }
        if reason == .tvOff { refreshSoon() }
    }

    // MARK: - State

    func refresh() async {
        refreshesStarted += 1
        let number = refreshesStarted
        do {
            let tvs = try await service.tvs()
            guard number > newestAnswer else { return }
            newestAnswer = number
            tv = tvs.first { $0.id == tv?.id } ?? tvs.first
            connectionMessage = nil
        } catch is CancellationError {
            // The app went to the background part-way through.
        } catch {
            guard number > newestAnswer else { return }
            newestAnswer = number
            connectionMessage = (error as? ServiceError ?? .failed).message
        }
    }

    /// Waits for a lull, so a run of presses causes one refresh, and gives the
    /// TV a moment to report the change.
    private func refreshSoon() {
        refreshTask?.cancel()
        refreshTask = Task {
            try? await Task.sleep(for: refreshDelay)
            if !Task.isCancelled { await refresh() }
        }
    }
}
