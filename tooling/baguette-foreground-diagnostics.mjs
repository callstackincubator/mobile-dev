import { sourcePatch } from "./baguette-source-patch.mjs";

const replaceOnce = sourcePatch("foreground timeout");

// Applies to the TokenDispatcher in AXPTranslatorBridge.swift. Requests sent without a bridge
// token, such as the application-by-PID lookup, keep their existing behavior.
export function addForegroundTimeoutDiagnostics(bridge) {
  const edits = [
    ["    private var deadlineForToken: [String: Date] = [:]", "    private var deadlineForToken: [String: Date] = [:]\n    private var timedOutTokens = Set<String>()"],
    ["        deadlineForToken.removeValue(forKey: token)", "        deadlineForToken.removeValue(forKey: token)\n        timedOutTokens.remove(token)"],
    ["    private func lookup(token: String)", `    func didTimeOut(token: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return timedOutTokens.contains(token)
    }

    private func markTimedOut(token: String) {
        lock.lock(); defer { lock.unlock() }
        timedOutTokens.insert(token)
    }

    private func lookup(token: String)`],
    ["            if remaining <= 0 { return TokenDispatcher.emptyResponse() }", "            if remaining <= 0 {\n                self.markTimedOut(token: key)\n                return TokenDispatcher.emptyResponse()\n            }"],
    ["                request, to: device, timeout: timeout", "                request, to: device, timeout: timeout, token: key"],
    ["        _ request: AnyObject, to device: NSObject, timeout: Double", "        _ request: AnyObject, to device: NSObject, timeout: Double, token: String? = nil"],
    ["        if group.wait(timeout: .now() + timeout) == .timedOut {", "        if group.wait(timeout: .now() + timeout) == .timedOut {\n            if let token { markTimedOut(token: token) }"],
  ];
  for (const [before, after] of edits) bridge = replaceOnce(bridge, before, after);
  return bridge;
}
