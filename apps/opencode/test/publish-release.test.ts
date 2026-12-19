import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publishRelease } from "../tooling/publish-release.mjs";

test("publishing advances the OpenCode Git package without downgrading", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "mobile-dev-opencode-release-"));
  try {
    const remote = join(scratch, "remote.git");
    const plugin = join(scratch, "plugin");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: scratch, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("init", "--bare", remote);
    await mkdir(plugin);
    const manifest = (version: string) => writeFile(join(plugin, "package.json"), JSON.stringify({ name: "mobile-dev-opencode", version }));
    for (const file of ["server.js", "gui-experimental.cjs", "runtime.json", "runtime.tar.gz"]) {
      await writeFile(join(plugin, file), "fixture");
    }
    const telemetry = join(plugin, "telemetry-environment.json");
    await writeFile(telemetry, JSON.stringify({ environment: "development" }));
    await manifest("0.1.200");
    await assert.rejects(publishRelease(plugin, "v0.1.200", remote, undefined), /requires a release build/);
    await writeFile(telemetry, JSON.stringify({ environment: "release" }));

    assert.equal((await publishRelease(plugin, "v0.1.200", remote, undefined)).published, true);
    await manifest("0.1.201");
    assert.equal((await publishRelease(plugin, "v0.1.201", remote, undefined)).published, true);
    const contents = git("--git-dir", remote, "show", "release/opencode:package.json");
    assert.equal(JSON.parse(contents).version, "0.1.201");
    assert.equal(git("--git-dir", remote, "show", "release/opencode:runtime.tar.gz"), "fixture");
    await manifest("0.1.200");
    assert.equal((await publishRelease(plugin, "v0.1.200", remote, undefined)).published, false);
    assert.equal(git("--git-dir", remote, "show", "release/opencode:package.json"), contents);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
