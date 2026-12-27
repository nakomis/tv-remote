import Testing

struct WatchPagesTests {

    @Test("The two pages are laid out as designed")
    func layout() {
        #expect(PadPages.all.map { $0.map { $0?.id } } == [
            ["home", "up", "exit", "left", "ok", "right", "back", "down", "next"],
            ["hdmi4", "volume-up", "power", nil, "mute", nil, "ps5", "volume-down", "next"],
        ])
    }

    @Test("Each button presses the service button of the same name, except Next")
    func actions() {
        for button in PadPages.all.joined().compactMap({ $0 }) {
            #expect(button.action == (button.id == "next" ? .nextPage : .press(button.id)))
        }
    }

    @Test("Only the arrows and volume repeat when held")
    func repeating() {
        let ids = PadPages.all.joined().compactMap { $0 }.filter(\.repeats).map(\.id)
        #expect(Set(ids) == ["up", "down", "left", "right", "volume-up", "volume-down"])
    }
}
