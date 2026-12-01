import test from "node:test";
import assert from "node:assert/strict";
import { bundledConfigSource, bundledTargetName, rewriteLaneConfig } from "../src/testing-run.ts";
import { blockingSession, explainBlockingSession, rewriteBlockingSession } from "../src/device-session-errors.ts";
import { tvosRuntimeMajor, tvosSceneLaunchIssue } from "../src/tvos-scene.ts";
import { createLaneExecutor } from "../src/testing-prepare.ts";
import type { DeviceOps } from "../src/testing-prepare.ts";
import { MatrixRegistry, startMatrix } from "../src/testing-matrix.ts";
import { projectLaneTargets } from "../src/testing-tools.ts";

const TV = "5787DB96-A801-46A8-8BFE-0F4F0771D80A";
const model = { provider: "openrouter" as const, model: "x/y" };

test("a tvOS bundled config pins the Apple TV on the iOS engine", () => {
  const source = bundledConfigSource({ platform: "ios", appleOs: "tvos", bundleId: "org.tv.app", device: TV });
  assert.match(source, new RegExp(`mobile\\(\\{ platform: "ios", device: .*${TV}`));
  assert.doesNotMatch(source, /tv_remote|defineTool/, "recorded tests carry their own press helpers");
});

test("the agent gets tv_remote only when a tvOS run has agent steps", () => {
  const target = { platform: "ios" as const, appleOs: "tvos" as const, bundleId: "org.tv.app", device: TV };
  const withAgent = bundledConfigSource(target, model, { agentSteps: true });
  assert.match(withAgent, /tools: \{ tv_remote: tvRemote \}/);
  assert.match(withAgent, /platforms: \['ios'\]/);
  assert.match(withAgent, /Focused item\(s\) now/);
  assert.match(withAgent, /engine: tv,/);
  assert.doesNotMatch(bundledConfigSource(target, model, { agentSteps: false }), /tv_remote/);
  assert.doesNotMatch(bundledConfigSource({ ...target, appleOs: undefined }, model, { agentSteps: true }), /tv_remote/, "an iPhone run never gets the remote");
});

test("a pinned tvOS target gets its own session name", () => {
  assert.equal(bundledTargetName({ platform: "ios", appleOs: "tvos", bundleId: "a", device: TV }), `ios-${TV}`);
});

test("a project lane config pins the Apple TV UDID and leaves the engine platform alone", () => {
  const config = `export default { targets: [{ name: "tv", engine: mobile({ platform: 'ios' }), app: { bundleId: "a" } }] };`;
  const out = rewriteLaneConfig(config, "tv", TV, "lane-1");
  assert.match(out, /platform: 'ios'/);
  assert.match(out, new RegExp(TV));
  assert.match(out, /session: "lane-1"/);
});

test("project lanes pick the target of the device's own OS", () => {
  const targets = [
    { name: "ios", platform: "ios", bundleId: "phone" }, { name: "tv", platform: "ios", appleOs: "tvos" as const, bundleId: "tv" },
    { name: "android", platform: "android", bundleId: "droid" },
  ];
  const lanes = projectLaneTargets(targets, [{ deviceId: "1", platform: "ios" }, { deviceId: "2", platform: "ios", appleOs: "tvos" }, { deviceId: "3", platform: "android" }]);
  assert.deepEqual(lanes, { ios: { name: "ios", bundleId: "phone" }, tvos: { name: "tv", bundleId: "tv" }, android: { name: "android", bundleId: "droid" } });
  assert.throws(() => projectLaneTargets([targets[0]!], [{ deviceId: "2", platform: "ios", appleOs: "tvos" }]), /no Apple TV \(tvOS\) target/);
  assert.throws(() => projectLaneTargets([targets[1]!], [{ deviceId: "1", platform: "ios" }]), /no ios target/);
  assert.throws(() => projectLaneTargets(targets, [{ deviceId: "1", platform: "ios" }], { ios: "tv" }), /no ios target named "tv"/);
});

test("a blocking agent-device session or daemon is named", () => {
  assert.deepEqual(blockingSession('ENGINE_FAILURE: Device is already in use by session "mobile-dev-recorder"'), { kind: "session", session: "mobile-dev-recorder" });
  assert.match(rewriteBlockingSession('Device is already in use by session "mobile-dev-recorder"'), /Mobile Dev's own session/);
  assert.match(rewriteBlockingSession('Device is already in use by session "my-agent"'), /not Mobile Dev's/);
  const daemon = blockingSession("Daemon (pid 4242, v0.21.33) is newer than this client (v0.21.20); refusing to replace it.");
  assert.deepEqual(daemon, { kind: "daemon", pid: 4242, daemon: "0.21.33", client: "0.21.20" });
  assert.match(explainBlockingSession(daemon!), /pid 4242/);
  assert.equal(rewriteBlockingSession("nothing blocking"), "nothing blocking");
});

test("tvOS 27 without a scene manifest is reported before launch", () => {
  assert.equal(tvosRuntimeMajor("tvOS 27.0"), 27);
  assert.equal(tvosRuntimeMajor("iOS 27.0"), undefined);
  assert.match(tvosSceneLaunchIssue({ runtime: "tvOS 27.0", hasSceneManifest: false, appId: "org.tv" })!, /UIApplicationSceneManifest/);
  assert.equal(tvosSceneLaunchIssue({ runtime: "tvOS 27.0", hasSceneManifest: true, appId: "org.tv" }), undefined);
  assert.equal(tvosSceneLaunchIssue({ runtime: "tvOS 18.5", hasSceneManifest: false, appId: "org.tv" }), undefined);
  assert.equal(tvosSceneLaunchIssue({ runtime: "iOS 27.0", hasSceneManifest: false, appId: "org.tv" }), undefined);
});

function machine(state: Record<string, { booted: boolean; apps: string[] }>) {
  const log: string[] = [];
  const ops: DeviceOps = {
    async isBooted(_p, id) { return state[id]!.booted; },
    async boot(_p, id) { log.push(`boot ${id}`); state[id]!.booted = true; return id; },
    async hasApp(_p, id, app) { return state[id]!.booted && state[id]!.apps.includes(app); },
    async copyApp(_p, from, to, app) { log.push(`copy ${from}->${to}`); state[to]!.apps.push(app); },
    async launch(_p, id) { log.push(`launch ${id}`); },
  };
  return { ops, log };
}
const lanes = [{ deviceId: "PHONE", platform: "ios" as const }, { deviceId: "TV", platform: "ios" as const, appleOs: "tvos" as const }];
const runLanes = async (ops: DeviceOps, apps: Record<string, string>) => {
  const executor = createLaneExecutor({ ops, apps, runTest: async () => ({ status: "passed", exitCode: 0, steps: [] }) });
  const { run, done } = startMatrix(new MatrixRegistry(), { testPath: "t", devices: lanes }, executor);
  await done;
  return run;
};

test("an Apple TV lane takes its own app id and never copies an iPhone build", async () => {
  const { ops, log } = machine({ PHONE: { booted: true, apps: ["phone.app"] }, TV: { booted: false, apps: [] } });
  const run = await runLanes(ops, { ios: "phone.app", tvos: "tv.app" });
  assert.equal(run.lanes[0]!.state, "passed");
  assert.equal(run.lanes[1]!.state, "error");
  assert.match(run.lanes[1]!.error!, /Apple TV simulator build/);
  assert.ok(log.includes("boot TV"));
  assert.equal(log.some(line => line.startsWith("copy")), false);
});

test("an Apple TV lane installs a simulator build when none of its OS has the app", async () => {
  const { ops, log } = machine({ PHONE: { booted: true, apps: ["phone.app"] }, TV: { booted: true, apps: [] } });
  ops.installBuild = async (id, app, os) => { log.push(`build ${os} ${app} -> ${id}`); return "installed"; };
  const run = await runLanes(ops, { ios: "phone.app", tvos: "tv.app" });
  assert.deepEqual(run.lanes.map(lane => lane.state), ["passed", "passed"]);
  assert.ok(log.includes("build tvos tv.app -> TV"));
});

test("an Apple TV lane fails with the UIScene explanation before anything launches", async () => {
  const { ops, log } = machine({ PHONE: { booted: true, apps: ["phone.app"] }, TV: { booted: true, apps: ["tv.app"] } });
  ops.launchIssue = async () => tvosSceneLaunchIssue({ runtime: "tvOS 27.0", hasSceneManifest: false, appId: "tv.app" });
  const run = await runLanes(ops, { ios: "phone.app", tvos: "tv.app" });
  assert.equal(run.lanes[1]!.state, "error");
  assert.match(run.lanes[1]!.error!, /UIApplicationSceneManifest/);
  assert.equal(log.includes("launch TV"), false);
});
