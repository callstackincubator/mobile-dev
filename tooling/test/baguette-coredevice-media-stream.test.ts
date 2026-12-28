import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveMediaStreamAtRuntime } from "../baguette-coredevice-media-stream.mjs";

const framework = `    func run() async {
        defer { done.signal() }
        var functions = MediaStreamFunctionsObject(words: mediaStreamFunctions(device: object))
    }

@_silgen_name("$s10CoreDevice20MediaStreamFunctionsV6deviceAcA06RemoteB0C_tcfC")
private func mediaStreamFunctions(device: __owned RemoteDeviceObject) -> MediaStreamFunctionsWords
`;

test("CoreDevice media stream integration resolves the initializer at runtime", () => {
  const updated = resolveMediaStreamAtRuntime(framework);
  assert.doesNotMatch(updated, /@_silgen_name/);
  assert.match(updated, /CoreDeviceFramework\.symbol\("\$s10CoreDevice20MediaStreamFunctionsV6deviceAcA06RemoteB0C_tcfC"\)/);
  assert.match(updated, /error = CoreDeviceError\.unavailable/);
  assert.throws(() => resolveMediaStreamAtRuntime(updated), /integration point changed/);
  const changed = framework.replace("A06RemoteB0C_tcfC", "A0B0C_tcfC");
  assert.throws(() => resolveMediaStreamAtRuntime(changed), /integration point changed/);
});
