import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sourcePatch } from "./baguette-source-patch.mjs";

const replaceOnce = sourcePatch("CoreDevice media stream");

// Baguette binds Xcode 26's MediaStreamFunctions(device: RemoteDevice) at link time. Xcode 27's
// CoreDevice only has init(device: Device), and RemoteDevice is not a Device there, so the binary
// cannot link. Resolve the initializer at runtime instead; a phone's stream reports unavailable
// without it. Simulators, the only devices Mobile Dev drives through Baguette, never call it.
export function resolveMediaStreamAtRuntime(framework) {
  framework = replaceOnce(framework,
    `        var functions = MediaStreamFunctionsObject(words: mediaStreamFunctions(device: object))
`,
    `        guard let words = mediaStreamFunctions(device: object) else {
            error = CoreDeviceError.unavailable
            return
        }
        var functions = MediaStreamFunctionsObject(words: words)
`);
  return replaceOnce(framework,
    `@_silgen_name("$s10CoreDevice20MediaStreamFunctionsV6deviceAcA06RemoteB0C_tcfC")
private func mediaStreamFunctions(device: __owned RemoteDeviceObject) -> MediaStreamFunctionsWords
`,
    `/// Looked up at runtime: only CoreDevice versions whose initializer takes a \`RemoteDevice\` have it.
private func mediaStreamFunctions(device: __owned RemoteDeviceObject) -> MediaStreamFunctionsWords? {
    typealias Initializer = @convention(thin) (__owned RemoteDeviceObject) -> MediaStreamFunctionsWords
    guard let pointer = CoreDeviceFramework.symbol("$s10CoreDevice20MediaStreamFunctionsV6deviceAcA06RemoteB0C_tcfC")
    else { return nil }
    return unsafeBitCast(pointer, to: Initializer.self)(device)
}
`);
}

export async function addRuntimeMediaStream(source) {
  const frameworkPath = join(source, "Sources/Baguette/Infrastructure/CoreDevice/Kit/CoreDeviceFramework.swift");
  const framework = await readFile(frameworkPath, "utf8");
  await writeFile(frameworkPath, resolveMediaStreamAtRuntime(framework));
}
