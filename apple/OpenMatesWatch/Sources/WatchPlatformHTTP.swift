// Execute the shared core's prepared Watch HTTPS requests with URLSession.
// Specification: specifications/architecture/client-core/specification.yml
// Assertions: client-core.viewmodel.capability-contract

import Foundation

final class WatchPlatformHTTP: ApplePlatformHttp, Sendable {
    private let context: WatchChatRequestContext
    private let session: URLSession
    private static let maximumResponseBytes = 16 * 1024 * 1024

    init(context: WatchChatRequestContext) {
        self.context = context
        let configuration = URLSessionConfiguration.ephemeral
        // Session verification derives its stable device fingerprint from the
        // same native User-Agent used when the Watch paired.
        configuration.httpAdditionalHeaders = APIClient.nativeClientHeaders
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration, delegate: RedirectRefusal(), delegateQueue: nil)
    }

    deinit {
        session.invalidateAndCancel()
    }

    func execute(request: ApplePlatformHttpRequest, completion: ApplePlatformHttpCompletion) {
        let task = Task {
            do {
                completion.succeed(response: try await perform(request))
            } catch CoreError.Cancelled {
                completion.fail(error: .cancelled)
            } catch CoreError.Forbidden {
                completion.fail(error: .forbidden)
            } catch CoreError.Offline {
                completion.fail(error: .offline)
            } catch {
                completion.fail(error: .invalidResponse)
            }
        }
        Task {
            await completion.waitUntilFinished()
            task.cancel()
        }
    }

    private func perform(_ input: ApplePlatformHttpRequest) async throws -> ApplePlatformHttpResponse {
        let origin = context.profile.apiBaseURL
        guard let url = URL(string: input.url), url.scheme == "https",
              let host = url.host, host.lowercased() == origin.host?.lowercased(),
              (url.port ?? 443) == (origin.port ?? 443), url.user == nil, url.password == nil else {
            throw CoreError.Forbidden
        }
        var request = URLRequest(url: url, timeoutInterval: Double(input.timeoutMs) / 1_000)
        request.httpMethod = input.method
        request.httpShouldHandleCookies = false
        request.httpBody = input.body
        for field in input.headers {
            request.addValue(field.value, forHTTPHeaderField: field.name)
        }
        do {
            try await context.check()
            let (bytes, result) = try await session.bytes(for: request)
            guard let response = result as? HTTPURLResponse,
                  response.url == url, (200..<600).contains(response.statusCode),
                  response.expectedContentLength <= Int64(Self.maximumResponseBytes) else {
                throw CoreError.ProtocolError
            }
            var data = Data()
            for try await byte in bytes {
                guard data.count < Self.maximumResponseBytes else { throw CoreError.ProtocolError }
                data.append(byte)
            }
            try await context.check()
            return ApplePlatformHttpResponse(
                status: UInt16(response.statusCode),
                headers: Self.headerFields(response, url: url),
                body: data
            )
        } catch is CancellationError {
            throw CoreError.Cancelled
        } catch let error as URLError {
            throw error.code == .cancelled ? CoreError.Cancelled : CoreError.Offline
        }
    }

    private static func headerFields(_ response: HTTPURLResponse, url: URL) -> [HttpFieldRecord] {
        response.allHeaderFields.flatMap { name, value -> [HttpFieldRecord] in
            guard let name = name as? String, let value = value as? String else { return [] }
            guard name.caseInsensitiveCompare("Set-Cookie") == .orderedSame else {
                return [HttpFieldRecord(name: name, value: value)]
            }
            // Foundation can coalesce Set-Cookie lines. Let its cookie parser
            // handle Expires commas and pass individual normalized fields to Rust.
            return HTTPCookie.cookies(withResponseHeaderFields: [name: value], for: url).map { cookie in
                let expired = cookie.expiresDate.map { $0 <= Date() } ?? false
                return HttpFieldRecord(name: name, value: cookie.name + "=" + (expired ? "" : cookie.value))
            }
        }
    }
}

private final class RedirectRefusal: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
