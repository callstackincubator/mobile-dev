import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sourcePatch } from "./baguette-source-patch.mjs";

const replaceOnce = sourcePatch("accessibility queue");

// AXPTranslator caches translations in nonatomic mutable dictionaries and processes simulator
// notifications on the main queue, so concurrent tree reads from server threads corrupt them.
// Setup, the tree walk, each hit-test probe, a press and the bridge's frontmost query take the
// main queue separately, so gestures queued there wait for one step rather than a whole read.
// Display geometry, the guest frontmost process and the application lookup stay off it.
export function confineAccessibilityToMainQueue(adapter) {
  adapter = replaceOnce(adapter,
    `        guard let translator = AXPTranslatorBridge.translator else { return nil }

        Self.stamp(token: token, on: translation)

        guard let frontmostRoot = AXPTranslatorBridge.macPlatformElement(
            translator: translator, translation: translation
        ) else {
            log("[ax] no mac platform element from translation")
            return nil
        }
`,
    `        let resolved = Self.onTranslatorQueue { () -> (translator: NSObject, root: NSObject)? in
            guard let translator = AXPTranslatorBridge.translator else { return nil }

            Self.stamp(token: token, on: translation)

            guard let frontmostRoot = AXPTranslatorBridge.macPlatformElement(
                translator: translator, translation: translation
            ) else {
                log("[ax] no mac platform element from translation")
                return nil
            }
            return (translator, frontmostRoot)
        }
        guard let (translator, frontmostRoot) = resolved else { return nil }
`);
  adapter = replaceOnce(adapter,
    `        _ = try withAXPContext(known: (geometry, pid)) { ctx in
            Self.stampElementTranslation(token: ctx.token, on: ctx.frontmostRoot)
            Self.stampSubtree(ctx.frontmostRoot, token: ctx.token, depthCap: Self.maxDepth)
            var found: [(node: AXNode, element: NSObject)] = []
            Self.collectElements(under: ctx.frontmostRoot, ctx: ctx, depth: 0, into: &found)
            let match = node.bestMatch(among: found.map(\\.node))
            if let element = found.first(where: { $0.node == match })?.element
                ?? hitElement(matching: node, screen: geometry, ctx: ctx)
            {
                pressed = Self.performPress(on: element)
            }
            return nil
        }
        return pressed
    }
`,
    `        _ = try withAXPContext(known: (geometry, pid)) { ctx in
            pressed = Self.onTranslatorQueue { pressOnTranslatorQueue(node, screen: geometry, ctx: ctx) }
            return nil
        }
        return pressed
    }

    private func pressOnTranslatorQueue(_ node: AXNode, screen geometry: AXScreen, ctx: AXPContext) -> Bool {
        Self.stampElementTranslation(token: ctx.token, on: ctx.frontmostRoot)
        Self.stampSubtree(ctx.frontmostRoot, token: ctx.token, depthCap: Self.maxDepth)
        var found: [(node: AXNode, element: NSObject)] = []
        Self.collectElements(under: ctx.frontmostRoot, ctx: ctx, depth: 0, into: &found)
        let match = node.bestMatch(among: found.map(\\.node))
        guard let element = found.first(where: { $0.node == match })?.element
            ?? hitElement(matching: node, screen: geometry, ctx: ctx)
        else { return false }
        return Self.performPress(on: element)
    }
`);
  adapter = replaceOnce(adapter,
    "    private func walkFrontmost(_ ctx: AXPContext) -> AXNode {\n",
    `    private func walkFrontmost(_ ctx: AXPContext) -> AXNode {
        Self.onTranslatorQueue { walkFrontmostOnTranslatorQueue(ctx) }
    }

    private func walkFrontmostOnTranslatorQueue(_ ctx: AXPContext) -> AXNode {
`);
  adapter = replaceOnce(adapter,
    "    private static func bridgeFrontmostPID(device: NSObject) -> Int32? {\n",
    `    private static func bridgeFrontmostPID(device: NSObject) -> Int32? {
        onTranslatorQueue { bridgeFrontmostPIDOnTranslatorQueue(device: device) }
    }

    private static func bridgeFrontmostPIDOnTranslatorQueue(device: NSObject) -> Int32? {
`);
  adapter = replaceOnce(adapter,
    "    private func discover(at point: Point, ctx: AXPContext, depthCap: Int) -> AXNode? {\n",
    `    private func discover(at point: Point, ctx: AXPContext, depthCap: Int) -> AXNode? {
        Self.onTranslatorQueue { discoverOnTranslatorQueue(at: point, ctx: ctx, depthCap: depthCap) }
    }

    private func discoverOnTranslatorQueue(at point: Point, ctx: AXPContext, depthCap: Int) -> AXNode? {
`);
  return replaceOnce(adapter,
    "    static var isAvailable: Bool { AXPTranslatorBridge.translator != nil }\n",
    `    static var isAvailable: Bool { AXPTranslatorBridge.translator != nil }

    /// Runs translator work on the main queue, where AXPTranslator handles notifications.
    static func onTranslatorQueue<T>(_ operation: () throws -> T) rethrows -> T {
        if Thread.isMainThread { return try operation() }
        return try DispatchQueue.main.sync(execute: operation)
    }
`);
}

export async function addAccessibilityQueue(source) {
  const adapterPath = join(source, "Sources/Baguette/Infrastructure/Simulator/Accessibility/AXPTranslatorAccessibility.swift");
  const adapter = await readFile(adapterPath, "utf8");
  await writeFile(adapterPath, confineAccessibilityToMainQueue(adapter));
}
