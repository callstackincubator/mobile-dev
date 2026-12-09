import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { physicalIosDeviceSchema } from "@mobile-dev/shared/ios-devices.ts";
import type { PhysicalIosDevice } from "@mobile-dev/shared/ios-devices.ts";
import { errorMessage } from "@mobile-dev/shared/protocol.ts";
import { errorCategory, ExpectedOperationError, expectedOutcome, FailureEpisodes } from "@mobile-dev/shared/error-reporting.ts";
import { listNativeIosConnections } from "./ios-native-capture.ts";
import type { NativeIosConnection } from "./ios-native-capture.ts";
import { captureServerError } from "./telemetry.ts";
import { physicalAppleTvEnabled } from "./physical-apple-tv.ts";

const execute = promisify(execFile);
type DeviceCommand = (file: string, args: string[], options: { encoding: "utf8"; timeout: number; maxBuffer: number; signal?: AbortSignal }) => Promise<{ stdout: string }>;
const text = z.string();
const identifier = z.uuid();
const physical = z.literal("physical");
const ios = z.enum(["iOS", "tvOS"]);
const success = z.literal("success");
const number = z.number();
const olderXcode = "Physical iOS discovery requires Xcode 27 or later. The selected Xcode's devicectl is older; iOS simulators still work.";
const hardware = z.object({ udid: text, marketingName: text, productType: text, reality: physical, platform: ios });
const state = z.object({ name: text });
const osVersionNumber = z.object({ stringValue: text });
const software = z.object({ osVersionNumber });
const transportType = text.optional();
const connection = z.object({ state: text, transportType, pairingState: text });
const properties = z.object({ hardware, state, software, connection });
const device = z.object({ identifier, properties });
const devices = z.array(device);
const info = z.object({ jsonVersion: number, outcome: success });
const result = z.object({ devices });
const response = z.object({ info, result });
const versioned = z.object({ info: z.object({ jsonVersion: number }) });

/** devicectl before Xcode 27 rejects the options discovery relies on, such as `--filter` and `--omit-deprecated-fields-in-json`. */
function rejectsDiscoveryOptions(error: unknown) {
  if (error === null || typeof error !== "object" || !("stderr" in error) || typeof error.stderr !== "string") return false;
  return /^Error: Unknown option '--/m.test(error.stderr);
}

function normalizedUdid(udid: string) {
  const compact = udid.replaceAll("-", "");
  return compact.toLowerCase();
}

export async function listIosDevices(signal?: AbortSignal, run: DeviceCommand | undefined = process.platform === "win32" ? undefined : execute, listConnections = listNativeIosConnections): Promise<PhysicalIosDevice[]> {
  signal?.throwIfAborted();
  if (!run) return [];
  // A physical Apple TV is opt-in: without the flag only iOS hardware is queried (and tvOS entries are dropped below).
  const appleTv = physicalAppleTvEnabled();
  const platforms = appleTv ? "(properties.hardware.platform = 'iOS' OR properties.hardware.platform = 'tvOS')" : "properties.hardware.platform = 'iOS'";
  const args = ["devicectl", "list", "devices", "--quiet", "--timeout", "10", "--omit-deprecated-fields-in-json",
    "--filter", `properties.hardware.reality = 'physical' AND ${platforms}`, "--json-output", "-"];
  let output: { stdout: string };
  try { output = await run("/usr/bin/xcrun", args, { encoding: "utf8", timeout: 15000, maxBuffer: 4 * 1024 * 1024, signal }); }
  catch (error) {
    if (rejectsDiscoveryOptions(error)) throw new ExpectedOperationError("unsupported_platform", olderXcode);
    throw error;
  }
  signal?.throwIfAborted();
  let payload: unknown;
  try { payload = JSON.parse(output.stdout); }
  catch { throw new SyntaxError("devicectl returned invalid device discovery JSON."); }
  const version = versioned.safeParse(payload);
  if (version.success && version.data.info.jsonVersion < 5) throw new ExpectedOperationError("unsupported_platform", olderXcode);
  const parsed = response.safeParse(payload);
  if (parsed.success === false) {
    const detail = z.prettifyError(parsed.error);
    throw new Error(`devicectl returned unsupported device discovery JSON. ${detail}`);
  }
  const knownDevices = parsed.data.result.devices.filter(({ properties }) => appleTv || properties.hardware.platform !== "tvOS");
  if (knownDevices.length === 0) return [];
  const connections = await listConnections();
  signal?.throwIfAborted();
  const transports = new Map<string, NativeIosConnection["transportType"]>();
  for (const connection of connections) {
    const udid = normalizedUdid(connection.udid);
    if (transports.get(udid) !== "wired") transports.set(udid, connection.transportType);
  }
  return knownDevices.map(({ identifier, properties }) => {
    const udid = normalizedUdid(properties.hardware.udid);
    const tvos = properties.hardware.platform === "tvOS";
    // An Apple TV has no USB pairing: it is only ever reached through CoreDevice over the network.
    const transport = tvos ? undefined : transports.get(udid);
    const { connection } = properties;
    const paired = connection.pairingState === "paired";
    // CoreDevice's connection state tracks its tunnel, which can close while usbmuxd still reaches the phone.
    const disconnectedState = connection.state === "connected" ? "disconnected" : connection.state;
    return {
      udid: properties.hardware.udid,
      coreDeviceId: identifier,
      name: properties.state.name,
      model: properties.hardware.marketingName,
      productType: properties.hardware.productType,
      // An Apple TV has no usbmuxd entry to fall back on, so CoreDevice's own state is the answer; a paired one
      // that is not connected has slept or left the network, which is not "offline" like a phone.
      state: tvos ? (connection.state === "connected" ? "connected" : paired ? "asleep" : connection.state) : transport ? "connected" : disconnectedState,
      runtime: `${tvos ? "tvOS" : "iOS"} ${properties.software.osVersionNumber.stringValue}`,
      platform: "ios",
      ...(tvos ? { appleOs: "tvos" as const } : {}),
      kind: "physical",
      transportType: transport ?? connection.transportType,
      pairingState: connection.pairingState,
    };
  });
}

export function registerIosDeviceTools(server: McpServer, discover: () => Promise<PhysicalIosDevice[]> = listIosDevices) {
  const physicalDevices = z.array(physicalIosDeviceSchema);
  const unavailable = text.optional();
  const failures = new FailureEpisodes();
  server.registerTool("mobile_list_ios_devices", {
    title: "List physical iOS devices",
    description: "Discover physical iPhones, iPads and Apple TVs with Xcode 27 and macOS USB or Wi-Fi device discovery. Returns the hardware UDID, appleOs (tvos for an Apple TV, which pairs over the network only), CoreDevice ID, transport, connection and pairing state. Includes remembered disconnected or unavailable devices. With an older Xcode or an unsupported Mac, returns no devices and the reason in unavailable. This does not open a developer tunnel or a screen stream.",
    inputSchema: {}, outputSchema: { physicalDevices, unavailable },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    try {
      const physicalDevices = await discover();
      const text = JSON.stringify(physicalDevices);
      failures.recover("physical_ios");
      return { content: [{ type: "text", text }], structuredContent: { physicalDevices } };
    } catch (error) {
      // An older Xcode or an Intel Mac has no physical iOS support. Panels poll this beside simulators, so report no devices rather than an error.
      if (expectedOutcome(error) === "unsupported_platform") {
        captureServerError(error, "ios.devices.discovery");
        const unavailable = errorMessage(error);
        return { content: [{ type: "text", text: unavailable }], structuredContent: { physicalDevices: [], unavailable } };
      }
      const category = errorCategory(error);
      const report = failures.shouldReport("physical_ios", category);
      captureServerError(error, "ios.devices.discovery", { report });
      const text = errorMessage(error);
      return { isError: true, content: [{ type: "text", text }] };
    }
  });
}
