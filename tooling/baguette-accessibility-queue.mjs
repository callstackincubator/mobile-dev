import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sourcePatch } from "./baguette-source-patch.mjs";

const replaceOnce = sourcePatch("accessibility queue");

// AXPTranslator caches translations in nonatomic mutable dictionaries and processes simulator
// notifications on the main queue, so concurrent tree reads from server threads corrupt them.
// Display geometry, the guest frontmost query and the application lookup stay off the main
// queue; root setup, the tree walk, each hit-test probe and a press take it separately, so
// gestures queued there wait for one step rather than a whole read.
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
    `        guard let translator = AXPTranslatorBridge.translator else { return nil }

        let root = Self.onTranslatorQueue { () -> NSObject? in
            Self.stamp(token: token, on: translation)
            return AXPTranslatorBridge.macPlatformElement(translator: translator, translation: translation)
        }
        guard let frontmostRoot = root else {
            log("[ax] no mac platform element from translation")
            return nil
        }
`);
  adapter = replaceOnce(adapter,
    `        _ = try withAXPContext(known: (geometry, pid)) { ctx in
            Self.stampElementTranslation(token: ctx.token, on: ctx.frontmostRoot)`,
    `        _ = try withAXPContext(known: (geometry, pid)) { ctx in Self.onTranslatorQueue {
            Self.stampElementTranslation(token: ctx.token, on: ctx.frontmostRoot)`);
  adapter = replaceOnce(adapter,
    `                pressed = Self.performPress(on: element)
            }
            return nil
        }`,
    `                pressed = Self.performPress(on: element)
            }
            return nil
        } }`);
  adapter = replaceOnce(adapter,
    `    private func walkFrontmost(_ ctx: AXPContext) -> AXNode {
        Self.stampElementTranslation(token: ctx.token, on: ctx.frontmostRoot)
        Self.stampSubtree(ctx.frontmostRoot, token: ctx.token, depthCap: Self.maxDepth)
        return AXNode.walk(
            from: ctx.frontmostRoot,
            transform: ctx.transform,
            depthCap: Self.maxDepth,
            deadline: ctx.deadline
        )
    }`,
    `    private func walkFrontmost(_ ctx: AXPContext) -> AXNode {
        Self.onTranslatorQueue {
            Self.stampElementTranslation(token: ctx.token, on: ctx.frontmostRoot)
            Self.stampSubtree(ctx.frontmostRoot, token: ctx.token, depthCap: Self.maxDepth)
            return AXNode.walk(
                from: ctx.frontmostRoot,
                transform: ctx.transform,
                depthCap: Self.maxDepth,
                deadline: ctx.deadline
            )
        }
    }`);
  adapter = replaceOnce(adapter,
    `        guard let translation = unsafeBitCast(imp, to: Fn.self)(translator, frontmost, 0, token as NSString) as? NSObject,
            translation.responds(to: NSSelectorFromString("pid"))
        else { return nil }
        return (translation.value(forKey: "pid") as? NSNumber)?.int32Value`,
    `        return onTranslatorQueue {
            guard let translation = unsafeBitCast(imp, to: Fn.self)(translator, frontmost, 0, token as NSString) as? NSObject,
                translation.responds(to: NSSelectorFromString("pid"))
            else { return nil }
            return (translation.value(forKey: "pid") as? NSNumber)?.int32Value
        }`);
  adapter = replaceOnce(adapter,
    "    private func discover(at point: Point, ctx: AXPContext, depthCap: Int) -> AXNode? {\n",
    `    private func discover(at point: Point, ctx: AXPContext, depthCap: Int) -> AXNode? {
        Self.onTranslatorQueue { discoverOnTranslatorQueue(at: point, ctx: ctx, depthCap: depthCap) }
    }

    private func discoverOnTranslatorQueue(at point: Point, ctx: AXPContext, depthCap: Int) -> AXNode? {
`);
  return replaceOnce(adapter,
    "    // MARK: - shared framework + dispatcher (process-wide)\n",
    `    // MARK: - shared framework + dispatcher (process-wide)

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
