import Foundation

/// The Digital Crown as an endless dial of a few positions.
///
/// Not one long range: watchOS takes memory for every position at the first
/// turn. Two million of them needed over 300 MB, and the watch killed the app.
/// The simulator has no such limit, so it does not show the problem.
enum CrownDial {
    static let positions = 100

    /// How far the crown turned, positive for up. Assumes the shorter way round.
    static func clicks(from old: Double, to new: Double) -> Int {
        let turned = Int((new - old).rounded())
        let half = positions / 2
        if turned > half { return turned - positions }
        if turned < -half { return turned + positions }
        return turned
    }
}
