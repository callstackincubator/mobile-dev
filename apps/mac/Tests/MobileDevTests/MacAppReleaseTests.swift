import Foundation
import Testing
@testable import MobileDev

struct MacAppReleaseTests {
  let desktop = MacAppRelease.Asset(name: "mobile-dev-1.10.0-mac-app-darwin-arm64.zip", state: "uploaded")

  @Test(arguments: ["1.9.12", "1.10.0-test.2"])
  func downloadsTheMatchingDesktopBuild(installed: String) throws {
    let release = MacAppRelease(tagName: "v1.10.0", draft: false, prerelease: false, assets: [desktop])
    let update = release.update(for: installed)
    let available = try #require(update)
    #expect(available.version == "1.10.0")
    #expect(available.download.absoluteString == "https://github.com/callstackincubator/mobile-dev/releases/download/v1.10.0/mobile-dev-1.10.0-mac-app-darwin-arm64.zip")
  }

  @Test(arguments: ["1.10.0", "1.11.0", "2.0.0-test.1"])
  func skipsCurrentAndOlderReleases(installed: String) {
    let release = MacAppRelease(tagName: "v1.10.0", draft: false, prerelease: false, assets: [desktop])
    let update = release.update(for: installed)
    #expect(update == nil)
  }

  @Test func requiresAStablePublishedRelease() {
    for (tag, draft, prerelease) in [("v1.10.0", true, false), ("v1.10.0", false, true), ("v1.10.0-beta.1", false, false)] {
      let release = MacAppRelease(tagName: tag, draft: draft, prerelease: prerelease, assets: [desktop])
      let update = release.update(for: "1.0.0")
      #expect(update == nil)
    }
  }

  @Test func skipsPluginAndIncompleteDesktopAssets() {
    let plugin = MacAppRelease.Asset(name: "mobile-dev-1.10.0-darwin-arm64.zip", state: "uploaded")
    let incomplete = MacAppRelease.Asset(name: desktop.name, state: "starter")
    let release = MacAppRelease(tagName: "v1.10.0", draft: false, prerelease: false, assets: [plugin, incomplete])
    let update = release.update(for: "1.0.0")
    #expect(update == nil)
  }
}
