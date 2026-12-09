import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { listIosDevices, registerIosDeviceTools } from "../src/ios-devices.ts";
import type { NativeIosConnection } from "../src/ios-native-capture.ts";
import { physicalIosDeviceSchema, physicalConnectionLabel } from "../../shared/src/ios-devices.ts";
import { ExpectedOperationError, expectedOutcome } from "../../shared/src/error-reporting.ts";

const coreDeviceId = "11111111-1111-4111-8111-111111111111";
const udid = "00008110-000A0B1C2D3E4000";

function device(transportType = "wired", connectionState = "connected") {
  return {
    identifier: coreDeviceId,
    properties: {
      hardware: { udid, marketingName: "iPhone 17 Pro", productType: "iPhone18,1", reality: "physical", platform: "iOS" },
      state: { name: "Test iPhone" }, software: { osVersionNumber: { components: [27, 0, 0, 0, 0], originalComponentsCount: 2, stringValue: "27.0" } },
      connection: { state: connectionState, transportType, pairingState: "paired" },
    },
  };
}

function response(devices: unknown[], jsonVersion = 5) {
  const payload = { info: { jsonVersion, outcome: "success" }, result: { devices } };
  return { stdout: JSON.stringify(payload) };
}

function unavailableDevice() {
  const source = device("wired", "unavailable");
  source.identifier = "22222222-2222-4222-8222-222222222222";
  source.properties.hardware.udid = "00008110-000A0B1C2D3E4001";
  Reflect.deleteProperty(source.properties.connection, "transportType");
  return source;
}

test("discovery uses the current USB or Wi-Fi connection even with a closed Xcode tunnel", async () => {
  const source = device("localNetwork", "disconnected");
  const payload = response([source]);
  const wifi: NativeIosConnection = { udid, transportType: "localNetwork" };
  const usb: NativeIosConnection = { udid: "00008110000a0b1c2d3e4000", transportType: "wired" };
  const run = async () => payload;
  const both = await listIosDevices(undefined, run, async () => [usb, wifi]);
  assert.deepEqual(both, [{ udid, coreDeviceId, name: "Test iPhone", model: "iPhone 17 Pro", productType: "iPhone18,1",
    state: "connected", runtime: "iOS 27.0", platform: "ios", kind: "physical", transportType: "wired", pairingState: "paired" }]);
  const wireless = await listIosDevices(undefined, run, async () => [wifi]);
  assert.equal(wireless[0].state, "connected");
  assert.equal(wireless[0].transportType, "localNetwork");
});

test("discovery reports a detached device as disconnected despite Xcode's tunnel state", async () => {
  const source = device("wired", "connected");
  const payload = response([source]);
  const other: NativeIosConnection = { udid: "00008110-000A0B1C2D3E4001", transportType: "wired" };
  const devices = await listIosDevices(undefined, async () => payload, async () => [other]);
  assert.equal(devices[0].state, "disconnected");
  assert.equal(devices[0].transportType, "wired");
});

test("an unavailable remembered iPhone without a transport does not block connected devices", async () => {
  const connected = device();
  const unavailable = unavailableDevice();
  const payload = response([connected, unavailable]);
  const devices = await listIosDevices(undefined, async () => payload, async () => [{ udid, transportType: "wired" }]);
  assert.equal(devices.length, 2);
  assert.equal(devices[0].udid, udid);
  assert.equal(devices[0].transportType, "wired");
  const remembered = devices[1];
  assert.equal(remembered.udid, unavailable.properties.hardware.udid);
  assert.equal(remembered.state, "unavailable");
  assert.equal(remembered.pairingState, "paired");
  assert.equal(remembered.transportType, undefined);
  const encoded = JSON.stringify(remembered);
  const serialized = JSON.parse(encoded);
  const transportReported = Object.hasOwn(serialized, "transportType");
  assert.equal(transportReported, false);
  const parsed = physicalIosDeviceSchema.safeParse(serialized);
  assert.equal(parsed.success, true);
});

test("transport labels distinguish an unreported transport from USB and Wi-Fi", () => {
  const missing = physicalConnectionLabel(undefined);
  const wired = physicalConnectionLabel("wired");
  const wireless = physicalConnectionLabel("localNetwork");
  assert.equal(missing, "Transport not reported");
  assert.equal(wired, "USB");
  assert.equal(wireless, "Wi-Fi");
});

test("discovery uses bounded devicectl JSON output and requests only physical iOS devices by default", async () => {
  const devices = await listIosDevices(undefined, async (file, args, options) => {
    assert.equal(file, "/usr/bin/xcrun");
    assert.deepEqual(args, ["devicectl", "list", "devices", "--quiet", "--timeout", "10", "--omit-deprecated-fields-in-json",
      "--filter", "properties.hardware.reality = 'physical' AND properties.hardware.platform = 'iOS'", "--json-output", "-"]);
    assert.equal(options.encoding, "utf8");
    assert.equal(options.timeout, 15000);
    assert.equal(options.maxBuffer, 4 * 1024 * 1024);
    return response([]);
  });
  assert.deepEqual(devices, []);
});

test("discovery exposes command failures and rejects unsupported or malformed output", async () => {
  const failure = new Error("xcrun: unable to find utility devicectl");
  const failed = listIosDevices(undefined, async () => { throw failure; });
  await assert.rejects(failed, failure);
  const old = response([], 3);
  const unsupported = listIosDevices(undefined, async () => old);
  await assert.rejects(unsupported, error => {
    assert.equal(expectedOutcome(error), "unsupported_platform");
    assert.match(String(error), /requires Xcode 27/);
    return true;
  });
  const missingName = device();
  Reflect.deleteProperty(missingName.properties.state, "name");
  const malformed = response([missingName]);
  const invalid = listIosDevices(undefined, async () => malformed);
  await assert.rejects(invalid, error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /unsupported device discovery JSON/);
    assert.match(error.message, /result\.devices\[0\]\.properties\.state\.name/);
    assert.doesNotMatch(error.message, /requires Xcode/);
    return true;
  });
  const invalidTransport = device();
  Reflect.set(invalidTransport.properties.connection, "transportType", 42);
  const invalidTransportPayload = response([invalidTransport]);
  const rejectedTransport = listIosDevices(undefined, async () => invalidTransportPayload);
  await assert.rejects(rejectedTransport, /properties\.connection\.transportType/);
  const invalidJson = listIosDevices(undefined, async () => ({ stdout: "PRIVATE_DEVICE_OUTPUT" }));
  await assert.rejects(invalidJson, { name: "SyntaxError", message: "devicectl returned invalid device discovery JSON." });

  const payload = response([device()]);
  const connectionFailure = new Error("Could not list physical iOS connections.");
  const missingConnections = listIosDevices(undefined, async () => payload, async () => { throw connectionFailure; });
  await assert.rejects(missingConnections, connectionFailure);
});

test("discovery reports an older Xcode's devicectl as unsupported instead of a command failure", async () => {
  // devicectl before Xcode 27 rejects the discovery options with its argument parser's usage error and exit status 64.
  const stderr = "Error: Unknown option '--omit-deprecated-fields-in-json'\nUsage: devicectl list devices [--quiet] [--timeout <seconds>] [--json-output <path>]\n";
  const rejected = Object.assign(new Error(`Command failed: /usr/bin/xcrun devicectl list devices\n${stderr}`), { code: 64, stdout: "", stderr });
  const older = listIosDevices(undefined, async () => { throw rejected; });
  await assert.rejects(older, error => {
    assert.ok(error instanceof ExpectedOperationError);
    assert.equal(error.outcome, "unsupported_platform");
    assert.match(error.message, /requires Xcode 27 or later/);
    assert.match(error.message, /simulators still work/);
    assert.doesNotMatch(error.message, /Command failed/);
    return true;
  });
  const failure = Object.assign(new Error("Command failed: /usr/bin/xcrun devicectl list devices"), { code: 1, stdout: "", stderr: "ERROR: The operation couldn't be completed." });
  const failed = listIosDevices(undefined, async () => { throw failure; });
  await assert.rejects(failed, failure);
});

test("discovery cancels its pending command and rejects an already cancelled request", { timeout: 2000 }, async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  let spawned!: () => void;
  const ready = new Promise<void>(resolve => { spawned = resolve; });
  let closed = Promise.resolve();
  const request = listIosDevices(controller.signal, async (_file, _args, options) => {
    assert.equal(options.signal, controller.signal);
    return await new Promise<{ stdout: string }>((resolve, reject) => {
      const child = execFile(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options, (error, stdout) => {
        if (error) reject(error);
        else resolve({ stdout });
      });
      child.once("spawn", spawned);
      closed = new Promise<void>(resolve => { child.once("close", resolve); });
    });
  });
  await ready;
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
  await closed;

  let commands = 0;
  const cancelled = listIosDevices(controller.signal, async () => {
    commands++;
    return response([]);
  });
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(commands, 0);
});

test("physical discovery is a read-only MCP tool that reports failures but lists no devices without physical iOS support", async t => {
  const server = new McpServer({ name: "ios-discovery-test", version: "1" });
  const source = device("localNetwork");
  const unavailable = unavailableDevice();
  const payload = response([source, unavailable]);
  const devices = await listIosDevices(undefined, async () => payload, async () => [{ udid, transportType: "localNetwork" }]);
  let fail = false;
  let unsupported = false;
  registerIosDeviceTools(server, async () => {
    if (unsupported) throw new ExpectedOperationError("unsupported_platform", "Physical iOS discovery requires Xcode 27 or later.");
    if (fail) throw new Error("Discovery unavailable");
    return devices;
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "ios-discovery-client", version: "1" });
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const tools = await client.listTools();
  const tool = tools.tools.find(tool => tool.name === "mobile_list_ios_devices");
  assert.equal(tool?.annotations?.readOnlyHint, true);
  assert.equal(tool?.annotations?.destructiveHint, false);
  const result = await client.callTool({ name: "mobile_list_ios_devices", arguments: {} });
  assert.deepEqual(result.structuredContent, { physicalDevices: devices });
  fail = true;
  const failed = await client.callTool({ name: "mobile_list_ios_devices", arguments: {} });
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent, undefined);
  assert.deepEqual(failed.content, [{ type: "text", text: "Discovery unavailable" }]);
  // Panels poll discovery beside simulators; a host without physical iOS support lists no devices instead of failing.
  unsupported = true;
  const older = await client.callTool({ name: "mobile_list_ios_devices", arguments: {} });
  assert.notEqual(older.isError, true);
  const reason = "Physical iOS discovery requires Xcode 27 or later.";
  assert.deepEqual(older.structuredContent, { physicalDevices: [], unavailable: reason });
  assert.deepEqual(older.content, [{ type: "text", text: reason }]);
});

const appleTvListing = () => JSON.stringify({ info: { jsonVersion: 5, outcome: "success" }, result: { devices: [{ identifier: "33333333-3333-4333-8333-333333333333", properties: {
  hardware: { udid: "00008110-000A0B1C2D3E4F00", marketingName: "Apple TV 4K", productType: "AppleTV14,1", reality: "physical", platform: "tvOS" },
  state: { name: "Living Room" }, software: { osVersionNumber: { stringValue: "27.0" } }, connection: { state: "connected", transportType: "localNetwork", pairingState: "paired" } } }] } });

test("a physical Apple TV is filtered out of discovery unless the opt-in flag is set", async () => {
  const saved = process.env.MOBILE_DEV_PHYSICAL_APPLE_TV;
  try {
    delete process.env.MOBILE_DEV_PHYSICAL_APPLE_TV;
    // devicectl would return it even when asked only for iOS (an old filter, a stand-in): it must still be dropped.
    const hidden = await listIosDevices(undefined, async () => ({ stdout: appleTvListing() }), async () => []);
    assert.deepEqual(hidden, []);
    process.env.MOBILE_DEV_PHYSICAL_APPLE_TV = "1";
    let filter = "";
    const shown = await listIosDevices(undefined, async (_file, args) => { filter = args[args.indexOf("--filter") + 1]!; return { stdout: appleTvListing() }; }, async () => []);
    assert.match(filter, /platform = 'tvOS'/);
    assert.deepEqual(shown.map(device => device.appleOs), ["tvos"]);
  } finally {
    if (saved === undefined) delete process.env.MOBILE_DEV_PHYSICAL_APPLE_TV; else process.env.MOBILE_DEV_PHYSICAL_APPLE_TV = saved;
  }
});
