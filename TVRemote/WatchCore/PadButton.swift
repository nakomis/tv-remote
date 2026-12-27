import Foundation

/// One square on the watch's 3×3 grid.
struct PadButton: Equatable, Identifiable, Sendable {
    enum Action: Equatable, Sendable {
        /// Press this button on the TV, by the service's name for it.
        case press(String)
        case nextPage
    }

    let id: String
    let title: String
    /// SF Symbol, or `nil` to show the title.
    let symbol: String?
    let action: Action
    /// Whether holding it down keeps pressing.
    let repeats: Bool

    init(_ id: String, _ title: String, symbol: String? = nil, repeats: Bool = false) {
        self.init(id: id, title: title, symbol: symbol, action: .press(id), repeats: repeats)
    }

    private init(id: String, title: String, symbol: String?, action: Action, repeats: Bool) {
        self.id = id
        self.title = title
        self.symbol = symbol
        self.action = action
        self.repeats = repeats
    }

    static let next = PadButton(id: "next", title: "Next page", symbol: "square.grid.3x3", action: .nextPage, repeats: false)
}

/// The pages, nine slots each, row by row. `nil` leaves a gap.
///
/// Next is always bottom right. The Digital Crown presses whatever is top
/// middle and bottom middle, so those should be a pair of opposites.
enum PadPages {
    static let all: [[PadButton?]] = [
        [
            PadButton("home", "Home", symbol: "house"),
            PadButton("up", "Up", symbol: "chevron.up", repeats: true),
            PadButton("exit", "Exit", symbol: "xmark"),
            PadButton("left", "Left", symbol: "chevron.left", repeats: true),
            PadButton("ok", "OK"),
            PadButton("right", "Right", symbol: "chevron.right", repeats: true),
            PadButton("back", "Back", symbol: "arrow.uturn.backward"),
            PadButton("down", "Down", symbol: "chevron.down", repeats: true),
            .next,
        ],
        [
            PadButton("hdmi4", "HDMI 4"),
            PadButton("volume-up", "Volume up", symbol: "speaker.plus", repeats: true),
            PadButton("power", "Power", symbol: "power"),
            nil,
            PadButton("mute", "Mute", symbol: "speaker.slash"),
            nil,
            PadButton("ps5", "PS5"),
            PadButton("volume-down", "Volume down", symbol: "speaker.minus", repeats: true),
            .next,
        ],
    ]

    static let topMiddle = 1
    static let bottomMiddle = 7
}
