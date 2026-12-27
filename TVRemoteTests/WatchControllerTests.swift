import Testing

@MainActor
struct WatchControllerTests {
    private let service = FakeService()
    private let controller: WatchController

    init() {
        controller = WatchController(
            service: service, refreshDelay: .milliseconds(20), messageDuration: .milliseconds(60)
        )
    }

    private func button(_ id: String) -> PadButton {
        PadPages.all.joined().compactMap { $0 }.first { $0.id == id }!
    }
    private var next: PadButton { button("next") }
    private func enabled() -> [String] {
        PadPages.all.joined().compactMap { $0 }.filter(controller.isEnabled).map(\.id)
    }
    private func settle() async { try? await Task.sleep(for: .milliseconds(80)) }

    // MARK: Pages and state

    @Test("Next cycles through the pages, even before any TV is known")
    func paging() async {
        #expect(controller.pageIndex == 0)
        #expect(await controller.tap(next))
        #expect(controller.pageIndex == 1)
        #expect(await controller.tap(next))
        #expect(controller.pageIndex == 0)
        #expect(service.presses.isEmpty)
    }

    @Test("Only what can work is enabled")
    func enabling() async {
        #expect(enabled() == ["next", "next"])
        for power in [WatchTV.Power.off, .waking] {
            service.tv = .sample(power)
            await controller.refresh()
            #expect(enabled() == ["next", "power", "next"])
        }
        service.tv = .sample(.on)
        await controller.refresh()
        #expect(enabled().count == 16)
    }

    @Test("A disabled button does nothing")
    func disabled() async {
        service.tv = .sample(.off)
        await controller.refresh()
        #expect(await controller.tap(button("up")) == false)
        #expect(service.presses.isEmpty)
        #expect(controller.failureCount == 0)
    }

    @Test("A failed refresh keeps the last known TV and says why")
    func failedRefresh() async {
        await controller.refresh()
        service.tvsError = ServiceError.unreachable
        await controller.refresh()
        #expect(controller.tv == .sample())
        #expect(controller.message == "Can't reach the TV service")
        #expect(controller.failureCount == 0)
        service.tvsError = ServiceError.unauthorised
        await controller.refresh()
        #expect(controller.message == "The TV service refused the token")
        service.tvsError = nil
        await controller.refresh()
        #expect(controller.message == nil)
    }

    @Test("A refresh cut short by the app closing is not a failure")
    func cancelledRefresh() async {
        service.tvsError = CancellationError()
        await controller.refresh()
        #expect(controller.message == nil)
    }

    @Test("Asks more often while the TV wakes, or while out of touch")
    func polling() async {
        #expect(controller.pollInterval == .seconds(1))
        await controller.refresh()
        #expect(controller.pollInterval == .seconds(5))
        service.tv = .sample(.waking)
        await controller.refresh()
        #expect(controller.pollInterval == .seconds(2))
        service.tvsError = ServiceError.unreachable
        await controller.refresh()
        #expect(controller.pollInterval == .seconds(1))
    }

    @Test("A slow refresh does not overwrite a newer one", arguments: [nil, ServiceError.unreachable])
    func staleRefresh(error: ServiceError?) async {
        service.tvsError = error
        service.holdingRefreshes = true
        let slow = Task { await controller.refresh() }
        await eventually { service.refreshes == 1 }
        service.holdingRefreshes = false
        service.tvsError = nil
        service.tv = .sample(muted: true)
        await controller.refresh()
        service.releaseRefreshes()
        await slow.value
        #expect(controller.tv?.muted == true)
        #expect(controller.message == nil)
    }

    @Test("A press that works shows the service is back")
    func pressClearsConnectionMessage() async {
        await controller.refresh()
        service.tvsError = ServiceError.unreachable
        await controller.refresh()
        #expect(controller.message != nil)
        #expect(await controller.tap(button("up")))
        #expect(controller.message == nil)
    }

    // MARK: Presses

    @Test("Page 2 presses are followed by a refresh; navigation is not")
    func refreshing() async {
        await controller.refresh()
        #expect(await controller.tap(button("up")))
        await settle()
        #expect(service.refreshes == 1)
        #expect(await controller.tap(button("mute")))
        await eventually { service.refreshes == 2 }
        #expect(service.presses == ["lg:up", "lg:mute"])
    }

    @Test("A failed press says why for a moment, and counts")
    func failedPress() async {
        await controller.refresh()
        for (error, text) in [
            (ServiceError.tvOff, "The TV is off"), (.failed, "That didn't work"), (.unreachable, "Can't reach the TV service"),
        ] {
            service.pressError = error
            #expect(await controller.tap(button("up")) == false)
            #expect(controller.message == text)
        }
        #expect(controller.failureCount == 3)
        await eventually { controller.message == nil }
    }

    @Test("Quick taps arrive in order, one at a time")
    func ordering() async {
        await controller.refresh()
        service.holding = true
        let taps = ["up", "left", "ok"].map { id in Task { await controller.tap(button(id)) } }
        for count in 1...3 {
            await eventually { service.presses.count == count }
            service.release()
        }
        for tap in taps { #expect(await tap.value) }
        #expect(service.presses == ["lg:up", "lg:left", "lg:ok"])
        #expect(service.mostInFlight == 1)
    }

    @Test("A failure discards the taps behind it")
    func discarding() async {
        await controller.refresh()
        service.holding = true
        service.pressError = ServiceError.unreachable
        let taps = ["up", "left", "ok"].map { id in Task { await controller.tap(button(id)) } }
        await eventually { service.presses.count == 1 }
        await settle()
        service.releaseAll()
        for tap in taps { #expect(await tap.value == false) }
        #expect(service.presses == ["lg:up"])
        #expect(controller.failureCount == 1)

        service.pressError = nil
        #expect(await controller.tap(button("down")))
    }

    // MARK: The crown

    @Test("The crown presses the top and bottom middle buttons of the page")
    func crown() async {
        await controller.refresh()
        await controller.turnCrown(by: 1)
        await controller.turnCrown(by: -1)
        await controller.tap(next)
        await controller.turnCrown(by: 1)
        await controller.turnCrown(by: -1)
        #expect(service.presses == ["lg:up", "lg:down", "lg:volume-up", "lg:volume-down"])
    }

    @Test("A fast spin leaves at most three clicks waiting")
    func crownBacklog() async {
        await controller.refresh()
        service.holding = true
        let first = Task { await controller.turnCrown(by: 1) }
        await eventually { service.presses.count == 1 }
        let rest = (0..<10).map { _ in Task { await controller.turnCrown(by: 1) } }
        await settle()
        service.releaseAll()
        await first.value
        for turn in rest { await turn.value }
        #expect(service.presses == Array(repeating: "lg:up", count: 4))
    }

    @Test("Reversing the crown drops what was waiting")
    func crownReversal() async {
        await controller.refresh()
        service.holding = true
        let up = Task { await controller.turnCrown(by: 3) }
        await eventually { service.presses.count == 1 }
        let down = Task { await controller.turnCrown(by: -1) }
        await settle()
        service.releaseAll()
        await up.value
        await down.value
        #expect(service.presses == ["lg:up", "lg:down"])
    }

    @Test("Changing page drops what was waiting")
    func crownPaging() async {
        await controller.refresh()
        service.holding = true
        let turn = Task { await controller.turnCrown(by: 3) }
        await eventually { service.presses.count == 1 }
        await controller.tap(next)
        service.releaseAll()
        await turn.value
        #expect(service.presses == ["lg:up"])
    }

    @Test("A failure drops the waiting clicks")
    func crownFailure() async {
        await controller.refresh()
        service.pressError = ServiceError.unreachable
        await controller.turnCrown(by: 3)
        #expect(service.presses == ["lg:up"])
        #expect(controller.failureCount == 1)
    }

    @Test("The crown does nothing while the TV is off or unknown")
    func crownOff() async {
        await controller.turnCrown(by: 1)
        service.tv = .sample(.off)
        await controller.refresh()
        await controller.turnCrown(by: 1)
        #expect(service.presses.isEmpty)
    }

    @Test("A turn on page 2 is followed by one refresh")
    func crownRefresh() async {
        await controller.refresh()
        await controller.tap(next)
        await controller.turnCrown(by: 3)
        await settle()
        #expect(service.presses.count == 3)
        #expect(service.refreshes == 2)
    }
}
