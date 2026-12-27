import Foundation
import Testing

/// Stands in for the TV service. Presses can be held until the test lets them go.
@MainActor
final class FakeService: TVService {
    var tv: WatchTV? = .sample()
    var tvsError: Error?
    var pressError: Error?
    private(set) var presses: [String] = []
    private(set) var refreshes = 0
    private(set) var inFlight = 0
    private(set) var mostInFlight = 0

    /// While true, each press waits for `release()`.
    var holding = false
    private var held: [CheckedContinuation<Void, Never>] = []

    /// Like `holding`, for refreshes. Each answers with the TV as it was when asked.
    var holdingRefreshes = false
    private var heldRefreshes: [CheckedContinuation<Void, Never>] = []

    func tvs() async throws -> [WatchTV] {
        refreshes += 1
        let answer = tv, error = tvsError
        if holdingRefreshes { await withCheckedContinuation { heldRefreshes.append($0) } }
        if let error { throw error }
        return answer.map { [$0] } ?? []
    }

    func releaseRefreshes() {
        holdingRefreshes = false
        heldRefreshes.forEach { $0.resume() }
        heldRefreshes = []
    }

    func press(_ button: String, on tvID: String) async throws {
        presses.append("\(tvID):\(button)")
        inFlight += 1
        mostInFlight = max(mostInFlight, inFlight)
        defer { inFlight -= 1 }
        if holding { await withCheckedContinuation { held.append($0) } }
        if let pressError { throw pressError }
    }

    func release() {
        if !held.isEmpty { held.removeFirst().resume() }
    }

    func releaseAll() {
        holding = false
        while !held.isEmpty { release() }
    }
}

extension WatchTV {
    static func sample(_ power: Power = .on, muted: Bool? = false) -> WatchTV {
        WatchTV(id: "lg", name: "LG", power: power, muted: muted, volume: 10)
    }
}

/// Waits for `condition`, giving up after two seconds.
@MainActor
func eventually(
    _ condition: () -> Bool,
    _ what: Comment = "condition never became true",
    sourceLocation: SourceLocation = #_sourceLocation
) async {
    let deadline = ContinuousClock.now + .seconds(2)
    while !condition() {
        guard ContinuousClock.now < deadline else {
            Issue.record(what, sourceLocation: sourceLocation)
            return
        }
        try? await Task.sleep(for: .milliseconds(2))
    }
}
