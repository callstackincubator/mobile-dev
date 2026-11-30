import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const dispatch = "packages/runtimes/agent-device/node_modules/agent-device/dist/apple/runner/AgentDeviceRunner/AgentDeviceRunnerUITests/RunnerTests+CommandDispatch.swift";
const patch = join(process.cwd(), "tooling/patch-agent-device.mjs");

test("the pinned runner lets tvOS remote presses skip host-app activation", async () => {
  const source = await readFile(dispatch, "utf8");
  assert.match(source, /requestedBundleId == nil, \(command\.command == \.remotePress \|\| \(command\.command == \.alert/);
  assert.ok(source.indexOf("command.command == .remotePress") < source.indexOf("var activeApp = mainOwned.app ?? app"));
});

test("the runner patch applies once and refuses an unknown runner", async () => {
  const root = await mkdtemp(join(tmpdir(), "patch-agent-device-"));
  const file = join(root, dispatch);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, "    var activeApp = mainOwned.app ?? app\n");
  const run = () => spawnSync(process.execPath, [patch], { cwd: root, encoding: "utf8" });
  assert.equal(run().status, 0);
  const patched = await readFile(file, "utf8");
  assert.equal(run().status, 0);
  assert.equal(await readFile(file, "utf8"), patched);
  // The unscoped alert guard is corrected without duplicating the patch.
  const unscoped = patched.replace("requestedBundleId == nil, (command.command == .remotePress || (command.command == .alert && (command.action ?? \"get\").lowercased() == \"get\"))", "requestedBundleId == nil, command.command == .remotePress || (command.command == .alert && (command.action ?? \"get\").lowercased() == \"get\")");
  assert.notEqual(unscoped, patched);
  await writeFile(file, unscoped);
  assert.equal(run().status, 0);
  assert.equal(await readFile(file, "utf8"), patched);
  // A runner patched by the earlier revision is upgraded in place.
  const old = "    if requestedBundleId == nil, command.command == .remotePress {\n      // mobile-dev patch: a remote press must reach the frontmost tvOS app, not the runner host app.\n      return .context(ActiveCommandContext(app: mainOwned.app ?? app))\n    }\n\n    var activeApp = mainOwned.app ?? app\n";
  await writeFile(file, old);
  assert.equal(run().status, 0);
  assert.equal(await readFile(file, "utf8"), patched);
  await writeFile(file, "unrelated\n");
  assert.notEqual(run().status, 0);
});
