import SwiftUI

struct MacUpdateBanner: View {
  @State private var update: MacAppRelease.Update?
  @AppStorage("dismissedMacUpdateVersion") private var dismissedVersion = ""

  var body: some View {
    VStack(spacing: 0) {
      if let update, update.version != dismissedVersion {
        Divider()
        HStack(spacing: 12) {
          Label("Mobile Dev \(update.version) is available.", systemImage: "arrow.down.circle")
          Spacer()
          Link("Download Mac app", destination: update.download)
          Button {
            dismissedVersion = update.version
          } label: {
            Image(systemName: "xmark")
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Dismiss update notice")
        }
        .padding(.horizontal)
        .padding(.vertical, 8)
      }
    }
    .task { await checkForUpdates() }
  }

  private func checkForUpdates() async {
    let bundle = Bundle.main
    let environment = bundle.object(forInfoDictionaryKey: "MobileDevTelemetryEnvironment") as? String
    guard environment == "release",
          let installed = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return }

    while !Task.isCancelled {
      do {
        let release = try await MacAppRelease.latest()
        try Task.checkCancellation()
        update = release.update(for: installed)
        try await Task.sleep(for: .seconds(3600))
      } catch {
        if Task.isCancelled { return }
        try? await Task.sleep(for: .seconds(900))
      }
    }
  }
}
