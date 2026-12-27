import Foundation

/// A television, as the service on Rey describes it.
struct WatchTV: Decodable, Equatable, Identifiable, Sendable {
    enum Power: String, Decodable, Sendable { case on, off, waking }

    let id: String
    let name: String
    let power: Power
    /// `nil` until the TV has said.
    let muted: Bool?
    let volume: Int?
}

enum ServiceError: Error, Equatable {
    case unreachable, unauthorised, tvOff, failed

    var message: String {
        switch self {
        case .unreachable: "Can't reach the TV service"
        case .unauthorised: "The TV service refused the token"
        case .tvOff: "The TV is off"
        case .failed: "That didn't work"
        }
    }
}

protocol TVService: Sendable {
    func tvs() async throws -> [WatchTV]
    func press(_ button: String, on tvID: String) async throws
}

/// Talks to the service that talks to the TV.
///
/// The TV itself wants a WebSocket, which watchOS denies to ordinary apps. Plain
/// HTTPS is allowed. The simulator permits both, so it cannot show the difference.
struct TVServiceClient: TVService {
    let baseURL: URL
    let token: String
    let session: URLSession

    /// Later than this, a press is a surprise rather than a response.
    private static let timeout: TimeInterval = 3

    func tvs() async throws -> [WatchTV] {
        struct Reply: Decodable { let tvs: [WatchTV] }
        let data = try await send(request("api/tvs"))
        guard let reply = try? JSONDecoder().decode(Reply.self, from: data) else { throw ServiceError.failed }
        return reply.tvs
    }

    func press(_ button: String, on tvID: String) async throws {
        var request = request("api/tvs/\(tvID)/press")
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(["button": button])
        _ = try await send(request)
    }

    private func request(_ path: String) -> URLRequest {
        var request = URLRequest(url: baseURL.appending(path: path), timeoutInterval: Self.timeout)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let data: Data, response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch is URLError {
            throw ServiceError.unreachable
        }
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200..<300: return data
        case 401: throw ServiceError.unauthorised
        case 409: throw ServiceError.tvOff
        default: throw ServiceError.failed
        }
    }
}
