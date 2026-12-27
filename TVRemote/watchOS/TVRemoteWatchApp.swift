import SwiftUI

@main
struct TVRemoteWatchApp: App {
    /// The front door's address for the service on Rey. It resolves to a home
    /// network address, so this only works on the home Wi-Fi.
    private static let serviceURL = URL(string: "https://tv.home.nakomis.com")!

    @State private var controller: WatchController

    init() {
        // Put there at build time from an untracked file: scripts/fetch-watch-token.sh.
        let token = Bundle.main.object(forInfoDictionaryKey: "TVServiceToken") as? String ?? ""
        let service = TVServiceClient(
            baseURL: Self.serviceURL, token: token, session: URLSession(configuration: .ephemeral)
        )
        _controller = State(initialValue: WatchController(service: service))
    }

    var body: some Scene {
        WindowGroup {
            GridView()
                .environment(controller)
                .preferredColorScheme(.dark)
        }
    }
}
