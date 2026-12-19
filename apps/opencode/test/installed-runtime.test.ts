import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { installedRuntime } from "../src/installed-runtime.ts";

test("packed runtimes are verified, unpacked once, and safe to open concurrently", { skip: process.platform === "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mobile-dev-opencode-runtime-"));
  try {
    const cache = join(root, "cache");
    const payload = join(root, "payload");
    const vendor = join(payload, "agent-device", "node_modules");
    await mkdir(vendor, { recursive: true });
    await writeFile(join(payload, "server.mjs"), "export {};\n");
    await writeFile(join(vendor, "fixture.js"), "export {};\n");
    const archive = join(root, "runtime.tar.gz");
    execFileSync("/usr/bin/tar", ["-czf", archive, "-C", payload, "."]);
    const sha256 = createHash("sha256").update(await readFile(archive)).digest("hex");
    const manifest = { platform: process.platform, arch: process.arch, sha256 };
    const packageRoot = pathToFileURL(`${root}/`);
    assert.equal((await installedRuntime(packageRoot, cache)).href, new URL("runtime/server.mjs", packageRoot).href);

    await writeFile(join(root, "runtime.json"), JSON.stringify({ ...manifest, sha256: "0".repeat(64) }));
    await assert.rejects(installedRuntime(packageRoot, cache), /failed its checksum/);

    await writeFile(join(root, "runtime.json"), JSON.stringify(manifest));
    const [first, second] = await Promise.all([installedRuntime(packageRoot, cache), installedRuntime(packageRoot, cache)]);
    assert.equal(first.href, second.href);
    assert.deepEqual(await readdir(cache), [sha256]);
    assert.equal(await readFile(new URL("agent-device/node_modules/fixture.js", first), "utf8"), "export {};\n");

    await rm(archive);
    assert.equal((await installedRuntime(packageRoot, cache)).href, first.href);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
