import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceProductDirectories } from "../src/ios-device-build.ts";

test("device products are per OS: iphoneos for iOS, appletvos for Apple TV, never simulator builds", async () => {
  const home = await mkdtemp(join(tmpdir(), "builds-"));
  try {
    const products = join(home, "proj", "ios", "build", "Build", "Products");
    for (const name of ["Debug-appletvsimulator", "Debug-iphonesimulator", "Debug-appletvos", "Debug-iphoneos"]) await mkdir(join(products, name), { recursive: true });
    assert.deepEqual(await deviceProductDirectories(join(home, "proj"), home, "tvos"), [join(products, "Debug-appletvos")]);
    assert.deepEqual(await deviceProductDirectories(join(home, "proj"), home), [join(products, "Debug-iphoneos")]);
  } finally { await rm(home, { recursive: true, force: true }); }
});
