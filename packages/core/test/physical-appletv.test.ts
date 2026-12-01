import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listIosDevices } from "../src/ios-devices.ts";
import { findDeviceBuild } from "../src/ios-device-build.ts";
import { resetIosSigning, resolveIosTeamId } from "../src/ios-signing.ts";
import { settlePhysicalIos } from "../src/physical-ios-settle.ts";
import { createLaneExecutor, physicalIosError, systemDeviceOps } from "../src/testing-prepare.ts";
import type { DeviceOps } from "../src/testing-prepare.ts";
import { MatrixRegistry, startMatrix } from "../src/testing-matrix.ts";
import { looksLikeMetroFailure, withMetroHint } from "../src/tvos-metro.ts";
import { deviceAppleOs, isRecordableDevice } from "../../shared/src/panel-target.ts";
import { physicalAvailability, physicalUnavailableHint } from "../../shared/src/ios-devices.ts";

process.env.MOBILE_DEV_PHYSICAL_APPLE_TV = "1"; // physical Apple TV support is opt-in

// Shaped like `devicectl list devices --json-output -` for an Apple TV 4K on Xcode 27.
const tvUdid = "00008110-000A0B1C2D3E4F00";
const tvId = "33333333-3333-4333-8333-333333333333";

function appleTv(connection: { state: string; pairingState?: string; transportType?: string }) {
  return {
    identifier: tvId,
    properties: {
      hardware: { udid: tvUdid, marketingName: "Apple TV 4K (3rd generation)", productType: "AppleTV14,1", reality: "physical", platform: "tvOS" },
      state: { name: "Living Room" }, software: { osVersionNumber: { components: [27, 0], originalComponentsCount: 2, stringValue: "27.0" } },
      connection: { pairingState: "paired", ...connection },
    },
  };
}
const listing = (...devices: unknown[]) => ({ stdout: JSON.stringify({ info: { jsonVersion: 5, outcome: "success" }, result: { devices } }) });
const nothingNative = async () => [];

test("discovery asks devicectl for iPhones and Apple TVs and carries the Apple TV's OS", async () => {
  let args: string[] = [];
  const [tv] = await listIosDevices(undefined, async (_file, a) => { args = a; return listing(appleTv({ state: "connected", transportType: "localNetwork" })); }, nothingNative);
  assert.match(args[args.indexOf("--filter") + 1]!, /platform = 'iOS' OR properties\.hardware\.platform = 'tvOS'/);
  assert.deepEqual(tv, { udid: tvUdid, coreDeviceId: tvId, name: "Living Room", model: "Apple TV 4K (3rd generation)", productType: "AppleTV14,1",
    state: "connected", runtime: "tvOS 27.0", platform: "ios", kind: "physical", transportType: "localNetwork", pairingState: "paired", appleOs: "tvos" });
  assert.equal(deviceAppleOs(tv!), "tvos");
  assert.equal(isRecordableDevice(tv), true);
});

test("an Apple TV is never wired, even when usbmuxd lists the same UDID", async () => {
  const [tv] = await listIosDevices(undefined, async () => listing(appleTv({ state: "connected", transportType: "localNetwork" })), async () => [{ udid: tvUdid, transportType: "wired" }]);
  assert.equal(tv!.transportType, "localNetwork");
});

test("a paired Apple TV with a closed tunnel is asleep, not offline, and says how to wake it", async () => {
  for (const connection of [{ state: "disconnected", transportType: "localNetwork" }, { state: "unavailable" }]) {
    const [tv] = await listIosDevices(undefined, async () => listing(appleTv(connection)), nothingNative);
    assert.equal(tv!.state, "asleep");
    assert.equal(physicalAvailability(tv!), "asleep");
    assert.equal(isRecordableDevice(tv), false);
    assert.match(physicalUnavailableHint(tv!) ?? "", /wake the Apple TV with its remote/i);
    assert.doesNotMatch(physicalUnavailableHint(tv!) ?? "", /USB|cable/i);
  }
});

test("an unpaired Apple TV points at Remote App and Devices, never at USB", async () => {
  const [tv] = await listIosDevices(undefined, async () => listing(appleTv({ state: "unavailable", pairingState: "unpaired" })), nothingNative);
  assert.equal(tv!.state, "unavailable");
  assert.equal(physicalAvailability(tv!), "unpaired");
  const hint = physicalUnavailableHint(tv!)!;
  assert.match(hint, /Remotes and Devices → Remote App and Devices/);
  assert.doesNotMatch(hint, /USB|cable/i);
});

test("a phone in the same state is still offline, with the unchanged message", async () => {
  const phone = { state: "disconnected", pairingState: "paired", appleOs: undefined };
  assert.equal(physicalAvailability(phone), "offline");
  assert.equal(physicalUnavailableHint({ name: "Test iPhone", ...phone }), "Test iPhone is not connected and paired. Reconnect and trust this Mac, then refresh Devices.");
});

test("signing resolves for an Apple TV exactly as for a phone: one team, the Apple Development identity", async () => {
  resetIosSigning();
  assert.equal(await resolveIosTeamId({ env: { MOBILE_DEV_IOS_TEAM_ID: "abcde12345" }, savedTeamFile: "/nonexistent/team.json" }), "ABCDE12345");
});

test("a tvOS device build is found by SDK directory and by DTPlatformName, never the iPhone one", async () => {
  const home = await mkdtemp(join(tmpdir(), "tv-builds-"));
  try {
    const products = join(home, "proj", "ios", "build", "Build", "Products");
    const dirs = { tv: join(products, "Debug-appletvos", "App.app"), phone: join(products, "Debug-iphoneos", "App.app"), mislabelled: join(products, "Release-appletvos", "Other.app") };
    for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
    const platforms = new Map([[dirs.tv, "appletvos"], [dirs.phone, "iphoneos"], [dirs.mislabelled, "iphoneos"]]);
    const commands = { run: async (_file: string, args: string[]) => {
      const plist = args.at(-1)!; const app = plist.slice(0, -"/Info.plist".length);
      return args.includes("CFBundleIdentifier") ? "com.example.tv" : platforms.get(app)!;
    } };
    assert.equal(await findDeviceBuild("com.example.tv", commands, join(home, "proj"), home, "tvos"), dirs.tv);
    assert.equal(await findDeviceBuild("com.example.tv", commands, join(home, "proj"), home), dirs.phone);
    platforms.set(dirs.tv, "iphoneos");
    assert.equal(await findDeviceBuild("com.example.tv", commands, join(home, "proj"), home, "tvos"), undefined, "a bundle built for another SDK is not installed");
  } finally { await rm(home, { recursive: true, force: true }); }
});

function tvMachine(overrides: { listing?: unknown[]; apps?: string[]; calls?: string[][]; home?: string } = {}) {
  const calls = overrides.calls ?? [];
  const commands = {
    adb: async () => "adb", aapt2: async () => null, readBinary: async () => Buffer.alloc(0),
    run: async (file: string, args: string[], options?: { timeout?: number }) => {
      calls.push([file, ...args, `timeout=${options?.timeout}`]);
      if (args.includes("apps")) return JSON.stringify({ result: { apps: (overrides.apps ?? []).map(bundleIdentifier => ({ bundleIdentifier })) } });
      if (args.includes("plutil") || file.endsWith("plutil")) return args.includes("CFBundleIdentifier") ? "com.example.tv" : "appletvos";
      if (args.includes("details")) return JSON.stringify({ result: { deviceProperties: { developerModeStatus: "disabled" } } });
      return "";
    },
  };
  const devices = overrides.listing ?? [appleTv({ state: "connected", transportType: "localNetwork" })];
  const wired = devices.flatMap(entry => (entry as { properties: { hardware: { platform: string; udid: string } } }).properties.hardware.platform === "iOS" ? [{ udid: tvUdid, transportType: "wired" as const }] : []);
  const listPhysical = () => listIosDevices(undefined, async () => listing(...devices), async () => wired);
  return { ops: systemDeviceOps({ simulators: {} as never, android: {} as never, drivers: (() => ({})) as never, commands, listPhysical }), calls };
}

test("an Apple TV passes ready without a Developer Mode check; an asleep one fails with the wake hint", async () => {
  process.env.MOBILE_DEV_IOS_TEAM_ID = "ABCDE12345";
  const saved = { team: process.env.AGENT_DEVICE_IOS_TEAM_ID, bundle: process.env.AGENT_DEVICE_IOS_BUNDLE_ID };
  try {
    const awake = tvMachine();
    await awake.ops.physicalIos!.ready(tvUdid, {});
    assert.equal(awake.calls.some(call => call.includes("details")), false, "tvOS has no Developer Mode to read");
    assert.equal(process.env.AGENT_DEVICE_IOS_TEAM_ID, "ABCDE12345");
    const asleep = tvMachine({ listing: [appleTv({ state: "disconnected", transportType: "localNetwork" })] });
    await assert.rejects(asleep.ops.physicalIos!.ready(tvUdid, {}), /asleep or off the network.*remote/i);
    const gone = tvMachine({ listing: [] });
    await assert.rejects(gone.ops.physicalIos!.ready(tvUdid, {}), /Apple TV: wake it with its remote/);
  } finally {
    delete process.env.MOBILE_DEV_IOS_TEAM_ID;
    for (const [key, value] of [["AGENT_DEVICE_IOS_TEAM_ID", saved.team], ["AGENT_DEVICE_IOS_BUNDLE_ID", saved.bundle]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    resetIosSigning();
  }
});

test("an iPhone still has its Developer Mode checked", async () => {
  process.env.MOBILE_DEV_IOS_TEAM_ID = "ABCDE12345";
  try {
    const phone = { ...appleTv({ state: "connected", transportType: "wired" }) };
    phone.properties.hardware = { ...phone.properties.hardware, platform: "iOS", productType: "iPhone18,1", marketingName: "iPhone 17 Pro" };
    const { ops, calls } = tvMachine({ listing: [phone] });
    await assert.rejects(ops.physicalIos!.ready(tvUdid, {}), /Developer Mode is off on Living Room/);
    assert.ok(calls.some(call => call.includes("details")));
  } finally { delete process.env.MOBILE_DEV_IOS_TEAM_ID; resetIosSigning(); }
});

test("an Apple TV lane installs the appletvos build, launches with devicectl and uses the network timeouts", async () => {
  const home = await mkdtemp(join(tmpdir(), "tv-run-"));
  process.env.MOBILE_DEV_IOS_TEAM_ID = "ABCDE12345";
  try {
    await mkdir(join(home, "proj", "ios", "build", "Build", "Products", "Debug-appletvos", "App.app"), { recursive: true });
    const { ops, calls } = tvMachine();
    const log: string[] = [];
    const executor = createLaneExecutor({ ops: ops as DeviceOps, apps: { tvos: "com.example.tv" }, projectPath: join(home, "proj"),
      runTest: async (lane, deviceId) => { log.push(`run ${lane.appleOs} ${deviceId}`); return { status: "passed", exitCode: 0, steps: [] }; } });
    const { run: matrix, done } = startMatrix(new MatrixRegistry(), { testPath: "t", devices: [{ deviceId: tvUdid, platform: "ios", appleOs: "tvos", kind: "physical" }] }, executor);
    await done;
    assert.equal(matrix.lanes[0]!.state, "passed", matrix.lanes[0]!.error);
    assert.deepEqual(log, [`run tvos ${tvUdid}`]);
    const devicectl = calls.filter(call => call[1] === "devicectl");
    const [apps, install, launch] = ["apps", "install", "launch"].map(word => devicectl.find(call => call.includes(word))!);
    assert.ok(apps.includes("timeout=45000") && apps.includes("30"), "reading apps waits for the network");
    assert.ok(install.includes("timeout=600000") && install.some(part => part.endsWith("Debug-appletvos/App.app")));
    assert.ok(launch.includes("timeout=90000"));
    assert.ok(devicectl.every(call => call.includes(tvUdid)));
  } finally { delete process.env.MOBILE_DEV_IOS_TEAM_ID; resetIosSigning(); await rm(home, { recursive: true, force: true }); }
});

test("with no Apple TV build the lane says how to build one for tvOS", async () => {
  const { ops } = tvMachine();
  const { run: matrix, done } = startMatrix(new MatrixRegistry(), { testPath: "t", devices: [{ deviceId: tvUdid, platform: "ios", appleOs: "tvos", kind: "physical" }] },
    createLaneExecutor({ ops: ops as DeviceOps, apps: { tvos: "com.example.tv" }, projectPath: "/nonexistent", runTest: async () => ({ status: "passed", exitCode: 0, steps: [] }) }));
  process.env.MOBILE_DEV_IOS_TEAM_ID = "ABCDE12345";
  try { await done; } finally { delete process.env.MOBILE_DEV_IOS_TEAM_ID; resetIosSigning(); }
  assert.match(matrix.lanes[0]!.error ?? "", /Debug-appletvos|Apple TV/);
});

test("a run that fails on a Metro connection error gets the LAN IP and Release explanation", async () => {
  assert.ok(looksLikeMetroFailure("Unable to load script. Make sure you're either running Metro"));
  assert.equal(looksLikeMetroFailure("Expected text 'Welcome' not found"), false);
  const { ops } = tvMachine({ apps: ["com.example.tv"] });
  process.env.MOBILE_DEV_IOS_TEAM_ID = "ABCDE12345";
  try {
    const { run: matrix, done } = startMatrix(new MatrixRegistry(), { testPath: "t", devices: [{ deviceId: tvUdid, platform: "ios", appleOs: "tvos", kind: "physical" }] },
      createLaneExecutor({ ops: ops as DeviceOps, apps: { tvos: "com.example.tv" }, runTest: async () => ({ status: "failed", exitCode: 1, steps: [], error: "Could not connect to the development server." }) }));
    await done;
    assert.match(matrix.lanes[0]!.result?.error ?? matrix.lanes[0]!.error ?? "", /RCT_METRO_HOST[\s\S]*Release build/);
  } finally { delete process.env.MOBILE_DEV_IOS_TEAM_ID; resetIosSigning(); }
  assert.equal(withMetroHint(withMetroHint("Unable to load script.")).split("Release build").length, 2, "the hint is added once");
});

test("devicectl failures on an Apple TV name the Apple TV, not Developer Mode or a phone", () => {
  const fail = (stderr: string) => physicalIosError(Object.assign(new Error("Command failed"), { stderr }), "Opening the app", "com.example.tv", "tvos").message;
  assert.match(fail("ERROR: The device is not connected (tunnel closed)"), /Apple TV is asleep or off the network/);
  assert.match(fail("Developer Mode is disabled"), /^Opening the app failed/);
  assert.doesNotMatch(fail("Developer Mode is disabled"), /Settings → Privacy & Security/);
  assert.match(fail("0xe800801f provisioning profile doesn't include"), /Register the Apple TV with your team/);
  const phone = physicalIosError(Object.assign(new Error("Command failed"), { stderr: "Developer Mode is disabled" }), "Opening the app", "com.app");
  assert.match(phone.message, /Settings → Privacy & Security → Developer Mode/);
});

test("settling an Apple TV waits longer and gives devicectl more time", async () => {
  let clock = 0; const timeouts: string[] = [];
  await settlePhysicalIos(tvUdid, async (_file, args) => {
    timeouts.push(args[args.indexOf("--timeout") + 1]!);
    return { stdout: JSON.stringify({ result: { runningProcesses: [{ executable: "file:///x/AgentDeviceRunnerUITests-Runner.app/AgentDeviceRunnerUITests-Runner" }] } }) };
  }, async ms => { clock += ms; }, () => clock, "tvos");
  assert.ok(clock >= 25_000 && clock <= 26_000, `waited ${clock}ms`);
  assert.ok(timeouts.every(value => value === "20"));
});
