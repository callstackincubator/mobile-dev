import Foundation
import os

struct MacAppRelease: Decodable {
  struct Asset: Decodable {
    let name: String
    let state: String
  }

  struct Update {
    let version: String
    let download: URL
  }

  let tagName: String
  let draft: Bool
  let prerelease: Bool
  let assets: [Asset]

  func update(for installedVersion: String) -> Update? {
    guard !draft, !prerelease, tagName.hasPrefix("v") else { return nil }
    let tagVersion = tagName.dropFirst()
    let version = String(tagVersion)
    let stableVersion = #/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)/#
    guard version.wholeMatch(of: stableVersion) != nil else { return nil }

    let installed = installedVersion.split(separator: "-", maxSplits: 1)
    guard let core = installed.first, core.wholeMatch(of: stableVersion) != nil else { return nil }
    let installedCore = String(core)
    let comparison = version.compare(installedCore, options: .numeric)
    let replacesPrerelease = comparison == .orderedSame && installed.count == 2
    guard comparison == .orderedDescending || replacesPrerelease else { return nil }

    let filename = "mobile-dev-\(version)-mac-app-darwin-arm64.zip"
    let uploaded = assets.contains { $0.name == filename && $0.state == "uploaded" }
    guard uploaded else { return nil }
    let download = URL(string: "https://github.com/callstackincubator/mobile-dev/releases/download/\(tagName)/\(filename)")!
    return Update(version: version, download: download)
  }

  static func latest() async throws -> MacAppRelease {
    let endpoint = URL(string: "https://api.github.com/repos/callstackincubator/mobile-dev/releases/latest")!
    var request = URLRequest(url: endpoint, timeoutInterval: 15)
    request.httpShouldHandleCookies = false
    request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
    let signposter = OSSignposter(subsystem: "com.callstack.mobile-dev", category: "updates")
    let interval = signposter.beginInterval("Check Mac app release")
    defer { signposter.endInterval("Check Mac app release", interval) }
    let (data, response) = try await URLSession.shared.data(for: request)
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      throw URLError(.badServerResponse)
    }
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    return try decoder.decode(Self.self, from: data)
  }
}
