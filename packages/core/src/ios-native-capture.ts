import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ExpectedOperationError } from "@mobile-dev/shared/error-reporting.ts";
import type { IosVideoBatch, StreamClass } from "@mobile-dev/shared/ios-video.ts";

export type NativeConfiguration = { revision: number; width: number; height: number; codec: string; description: Buffer; bitDepth?: number; streamClass?: StreamClass };
export type AppleOs = "ios" | "tvos";
export type NativeOpenOptions = { appleOs?: AppleOs; pairingDirectory?: string };
export type NativeBatch = { generation: number; frames: { data: Buffer; timestamp: number; key: boolean }[]; configuration?: NativeConfiguration; dropped: number };
export type NativeTouchSample = { phase: number; x: number; y: number; width: number; height: number };
export type NativeCapture = { read(): Promise<NativeBatch>; touch(samples: NativeTouchSample[], generation: number): Promise<void>; requestKeyframe(): void; close(): Promise<void> };
export type IosCapture = { read(): Promise<IosVideoBatch>; touch(samples: NativeTouchSample[], generation: number): Promise<void>; reset(): Promise<void>; close(): Promise<void> };
export type NativeIosConnection = { udid: string; transportType: "wired" | "localNetwork" };
type NativeAddon = {
  initializeTelemetry(): void;
  openDevice(udid: string, options?: NativeOpenOptions): Promise<NativeCapture>;
  listDeviceConnections(): Promise<NativeIosConnection[]>;
};
let addon: NativeAddon | undefined;

function nativeAddon(): NativeAddon {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new ExpectedOperationError("unsupported_platform", "Physical iOS device support requires an Apple Silicon Mac.");
  if (addon === undefined) {
    // Bundles, and the chunks they split into, sit in dist/ beside the addon.
    const bundled = import.meta.url.endsWith(".mjs");
    const root = bundled ? "./ios-mirror/" : "../../native/vendor/ios-mirror/";
    const url = new URL(`${root}darwin-arm64.node`, import.meta.url);
    const path = fileURLToPath(url);
    if (existsSync(path) === false) throw new Error("The physical iOS capture addon is missing. Run npm run rebuild:ios-mirror and rebuild the plugin.");
    const require = createRequire(import.meta.url);
    const loaded: NativeAddon = require(path);
    addon = loaded;
  }
  return addon;
}

export async function openNativeIosCapture(udid: string, appleOs: AppleOs = "ios"): Promise<NativeCapture> {
  const loaded = nativeAddon();
  loaded.initializeTelemetry();
  // An Apple TV is never on usbmuxd: the addon opens it through network pairing instead.
  return loaded.openDevice(udid, { appleOs, ...(process.env.MOBILE_DEV_TVOS_PAIRING_DIR ? { pairingDirectory: process.env.MOBILE_DEV_TVOS_PAIRING_DIR } : {}) });
}

export async function listNativeIosConnections(): Promise<NativeIosConnection[]> {
  const loaded = nativeAddon();
  return loaded.listDeviceConnections();
}
