// Subprocess dependencies from Baguette fd0eefe55e1e1e3df7878bf05674e01596fdee09
// (Apache-2.0). These fixtures let the real adapter run without SwiftPM downloads.
import Foundation

protocol Subprocess: AnyObject, Sendable {
    func run(
        executable: URL,
        arguments: [String],
        onBytes: @escaping @Sendable (Data) -> Void,
        onExit: @escaping @Sendable (Int32) -> Void
    ) throws
    func terminate()
    func kill()
}

enum SubprocessError: Error, Equatable {
    case notInteractive
}
