import Foundation
import Testing

/// Answers requests in place of the network, and remembers the last one.
private final class StubProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var answer: Result<(Int, String), URLError> = .success((200, ""))
    nonisolated(unsafe) static var last: (request: URLRequest, body: String)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        var body = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 {
                body.append(buffer, count: count)
            }
        }
        Self.last = (request, String(decoding: body, as: UTF8.self))
        switch Self.answer {
        case .failure(let error):
            client?.urlProtocol(self, didFailWithError: error)
        case .success(let (status, text)):
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(text.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}

@Suite(.serialized)
struct WatchClientTests {
    private let client: TVServiceClient = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        return TVServiceClient(
            baseURL: URL(string: "https://tv.example")!, token: "secret",
            session: URLSession(configuration: configuration)
        )
    }()

    @Test("Lists the TVs, sending the token")
    func list() async throws {
        StubProtocol.answer = .success((200, """
            {"tvs":[{"id":"lg","name":"LG","power":"waking","muted":null,"volume":null},
                    {"id":"b","name":"Bedroom","power":"on","muted":true,"volume":7}]}
            """))
        let tvs = try await client.tvs()
        #expect(tvs == [
            WatchTV(id: "lg", name: "LG", power: .waking, muted: nil, volume: nil),
            WatchTV(id: "b", name: "Bedroom", power: .on, muted: true, volume: 7),
        ])
        let request = try #require(StubProtocol.last?.request)
        #expect(request.url?.absoluteString == "https://tv.example/api/tvs")
        #expect(request.httpMethod == "GET")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer secret")
    }

    @Test("Presses a button, giving up after three seconds")
    func press() async throws {
        StubProtocol.answer = .success((204, ""))
        try await client.press("volume-up", on: "lg")
        let last = try #require(StubProtocol.last)
        #expect(last.request.url?.absoluteString == "https://tv.example/api/tvs/lg/press")
        #expect(last.request.httpMethod == "POST")
        #expect(last.request.value(forHTTPHeaderField: "Authorization") == "Bearer secret")
        #expect(last.request.timeoutInterval == 3)
        #expect(last.body == #"{"button":"volume-up"}"#)
    }

    @Test("Explains failures", arguments: [
        (401, ServiceError.unauthorised), (409, .tvOff), (403, .failed), (404, .failed), (502, .failed),
    ])
    func statuses(status: Int, expected: ServiceError) async {
        StubProtocol.answer = .success((status, "{}"))
        await #expect(throws: expected) { try await client.press("up", on: "lg") }
        if status != 409 { await #expect(throws: expected) { try await client.tvs() } }
    }

    @Test("Says so when the service cannot be reached")
    func unreachable() async {
        for code in [URLError.Code.timedOut, .cannotFindHost, .notConnectedToInternet] {
            StubProtocol.answer = .failure(URLError(code))
            await #expect(throws: ServiceError.unreachable) { try await client.press("up", on: "lg") }
        }
    }

    @Test("A reply that is not the expected JSON is a failure")
    func nonsense() async {
        StubProtocol.answer = .success((200, "<html>"))
        await #expect(throws: ServiceError.failed) { try await client.tvs() }
    }
}
