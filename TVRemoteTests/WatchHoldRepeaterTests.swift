import Testing

@MainActor
struct WatchHoldRepeaterTests {
    private let repeater = HoldRepeater(delay: .milliseconds(100), interval: .milliseconds(10))
    private func pause(_ milliseconds: Int) async { try? await Task.sleep(for: .milliseconds(milliseconds)) }

    @Test("A tap fires once")
    func tap() async {
        var count = 0
        repeater.begin { count += 1; return true }
        await eventually { count == 1 }
        repeater.end()
        await pause(200)
        #expect(count == 1)
    }

    @Test("A tap released before its press has even started still fires")
    func instantTap() async {
        var count = 0
        repeater.begin { count += 1; return true }
        repeater.end()
        await pause(200)
        #expect(count == 1)
    }

    @Test("A hold fires at once, then repeats after the delay until released")
    func hold() async {
        var times: [ContinuousClock.Instant] = []
        repeater.begin { times.append(.now); return true }
        await eventually { times.count >= 4 }
        repeater.end()
        let stopped = times.count
        #expect(times[1] - times[0] >= .milliseconds(95))
        await pause(60)
        #expect(times.count == stopped)
    }

    @Test("Letting go during a slow press lets it finish and sends no more")
    func releaseMidPress() async {
        var started = 0, finished = 0, wasCancelled = false
        repeater.begin {
            started += 1
            try? await Task.sleep(for: .milliseconds(150))
            wasCancelled = Task.isCancelled
            finished += 1
            return true
        }
        await eventually { started == 1 }
        repeater.end()
        await pause(350)
        #expect(started == 1)
        #expect(finished == 1)
        #expect(!wasCancelled)
    }

    @Test("A failure stops the repeating")
    func failure() async {
        var count = 0
        repeater.begin { count += 1; return count < 3 }
        await pause(300)
        #expect(count == 3)
        repeater.end()
    }
}
