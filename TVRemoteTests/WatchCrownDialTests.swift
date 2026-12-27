import Testing

struct WatchCrownDialTests {

    @Test("Counts clicks, including across the join of the dial", arguments: [
        (0.0, 1.0, 1), (5, 3, -2), (10, 10, 0),
        (99, 0, 1), (98, 1, 3), (0, 99, -1), (1, 98, -3),
    ])
    func clicks(old: Double, new: Double, expected: Int) {
        #expect(CrownDial.clicks(from: old, to: new) == expected)
    }

    @Test("Stays small, as watchOS takes memory for every position")
    func size() {
        #expect(CrownDial.positions <= 1000)
    }
}
