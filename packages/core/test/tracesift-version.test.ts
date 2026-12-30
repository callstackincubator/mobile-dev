import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { compareVersions, traceSiftVersionState } from "@mobile-dev/shared/tracesift-version.ts";
import { TraceSiftClient, TraceSiftError } from "../src/tracesift-client.ts";

test("versions compare by semver precedence", () => {
  assert.equal(compareVersions("0.7.0", "0.8.0"), -1);
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1);
  assert.equal(compareVersions("0.8.0", "0.8.0+build"), 0);
  assert.equal(compareVersions("0.8.0-beta.2", "0.8.0-beta.10"), -1);
  assert.equal(compareVersions("0.8.0-beta", "0.8.0"), -1);
});

test("the version state follows the minimum, the pin and the registry", () => {
  assert.equal(traceSiftVersionState("0.7.0"), "update_required");
  assert.equal(traceSiftVersionState("0.8.0", "0.8.1"), "update_available");
  assert.equal(traceSiftVersionState("0.8.0", "0.7.0"), "ok");
  assert.equal(traceSiftVersionState(undefined, "0.9.0"), "ok");
  assert.equal(traceSiftVersionState("0.7.0", undefined, "needs_init"), "needs_init");
  assert.equal(traceSiftVersionState(undefined, undefined, "missing_cli"), "missing");
});

async function temporary(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "tracesift-version-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function cliPackage(root: string, version: string) {
  const directory = join(root, "lib", "@callstack", "tracesift");
  await mkdir(join(directory, "src"), { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({ name: "@callstack/tracesift", version }));
  const script = join(directory, "src", "cli.js");
  await writeFile(script, "#!/bin/sh\n");
  await chmod(script, 0o755);
  const shim = join(root, "tracesift");
  await symlink(script, shim);
  return shim;
}

const registry = (t: TestContext, respond: () => Promise<Response>) => t.mock.method(globalThis, "fetch", respond);

test("the installed version is read from the package behind the bin shim", async t => {
  const root = await temporary(t);
  registry(t, async () => Response.json({ version: "0.8.0" }));
  const client = new TraceSiftClient(await cliPackage(root, "0.7.0"), join(root, "home"), join(root, "recordings"));
  assert.deepEqual(await client.versionInfo(), { commandFound: true, installedVersion: "0.7.0", latestVersion: "0.8.0", targetVersion: "0.8.0" });
});

test("a custom build has an unknown version and a missing command is not found", async t => {
  const root = await temporary(t);
  registry(t, async () => { throw new Error("offline"); });
  const custom = join(root, "custom");
  await writeFile(custom, "#!/bin/sh\n", { mode: 0o755 });
  assert.deepEqual(await new TraceSiftClient(custom, root, root).versionInfo(), { commandFound: true, targetVersion: "0.8.0" });
  assert.deepEqual(await new TraceSiftClient(join(root, "absent"), root, root).versionInfo(), { commandFound: false, targetVersion: "0.8.0" });
});

test("the latest version is cached in memory and on disk", async t => {
  const root = await temporary(t);
  const fetch = registry(t, async () => Response.json({ version: "0.9.0" }));
  const client = new TraceSiftClient("tracesift", root, root);
  assert.equal(await client.latestVersion(), "0.9.0");
  assert.equal(await client.latestVersion(), "0.9.0");
  assert.equal(await new TraceSiftClient("tracesift", root, root).latestVersion(), "0.9.0");
  assert.equal(fetch.mock.callCount(), 1);
});

test("offline, a stale answer stands and the registry is not retried at once", async t => {
  const root = await temporary(t);
  await writeFile(join(root, "latest-version.json"), JSON.stringify({ version: "0.8.1", checkedAt: 0 }));
  const fetch = registry(t, async () => { throw new Error("offline"); });
  const client = new TraceSiftClient("tracesift", root, root);
  assert.equal(await client.latestVersion(), "0.8.1");
  assert.equal(await client.latestVersion(), "0.8.1");
  assert.equal(fetch.mock.callCount(), 1);
  assert.match(await readFile(join(root, "latest-version.json"), "utf8"), /"checkedAt":0/);
});

test("an unusable registry answer is ignored", async t => {
  const root = await temporary(t);
  registry(t, async () => Response.json({ version: "latest; rm -rf /" }));
  assert.equal(await new TraceSiftClient("tracesift", root, root).latestVersion(), undefined);
});

test("installing is refused when TRACE_SIFT_COMMAND is set", async t => {
  const root = await temporary(t);
  const fetch = registry(t, async () => Response.json({ version: "0.8.0" }));
  const previous = process.env.TRACE_SIFT_COMMAND;
  process.env.TRACE_SIFT_COMMAND = join(root, "custom");
  t.after(() => { if (previous === undefined) delete process.env.TRACE_SIFT_COMMAND; else process.env.TRACE_SIFT_COMMAND = previous; });
  await assert.rejects(new TraceSiftClient(undefined, root, root).installCli(),
    error => error instanceof TraceSiftError && /Nothing was installed.*TRACE_SIFT_COMMAND/.test(error.message));
  assert.equal(fetch.mock.callCount(), 0);
});

test("the profiler setup flags a package older than the CLI", async t => {
  const root = await temporary(t);
  registry(t, async () => { throw new Error("offline"); });
  const project = join(root, "app");
  const profiler = join(project, "node_modules", "@callstack", "tracesift-profiler");
  await mkdir(profiler, { recursive: true });
  await writeFile(join(project, "package.json"), "{}");
  const client = new TraceSiftClient(await cliPackage(root, "0.8.1"), join(root, "home"), root);
  await writeFile(join(profiler, "package.json"), JSON.stringify({ version: "0.7.0" }));
  const old = await client.profilerSetup(project);
  assert.equal(old.outdated, true);
  assert.equal(old.command, "npm install --save-dev @callstack/tracesift-profiler@0.8.1");
  await writeFile(join(profiler, "package.json"), JSON.stringify({ version: "0.8.1" }));
  assert.equal((await client.profilerSetup(project)).outdated, false);
});
