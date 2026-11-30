import test from "node:test";
import assert from "node:assert/strict";
import { appleOsOfPlatformName, appleOsOfRuntime, isTvOSRuntime, nativeSourceTargetsTvOS, targetForDevice, xcodeSdkSuffixes } from "../src/apple-os.ts";
import { deviceAppleOs, isRecordableDevice, recordablePlatform } from "../src/panel-target.ts";

const phone = { udid: "A", name: "iPhone", state: "Booted", runtime: "iOS 26.0" };
const tv = { udid: "B", name: "Apple TV 4K", state: "Booted", runtime: "tvOS 27.0" };

test("classifies runtimes and DTPlatformName", () => {
  assert.equal(isTvOSRuntime("tvOS 27.0"), true);
  assert.equal(appleOsOfRuntime("iOS 26.0"), "ios");
  assert.equal(appleOsOfRuntime(undefined), "ios");
  assert.equal(appleOsOfPlatformName("appletvsimulator"), "tvos");
  assert.equal(appleOsOfPlatformName("appletvos"), "tvos");
  assert.equal(appleOsOfPlatformName("iphonesimulator"), "ios");
  assert.equal(appleOsOfPlatformName("watchos"), undefined);
  assert.deepEqual(xcodeSdkSuffixes("tvos"), ["-appletvos"]);
});

test("detects tvOS in Podfile and pbxproj sources", () => {
  assert.equal(nativeSourceTargetsTvOS("platform :tvos, '17.0'", "podfile"), true);
  assert.equal(nativeSourceTargetsTvOS("platform :ios, '15.1'", "podfile"), false);
  assert.equal(nativeSourceTargetsTvOS("SDKROOT = appletvos;", "pbxproj"), true);
  assert.equal(nativeSourceTargetsTvOS("SDKROOT = iphoneos;", "pbxproj"), false);
});

test("a tvOS simulator stays platform ios and is recordable once booted", () => {
  assert.equal(recordablePlatform(tv), "ios");
  assert.equal(deviceAppleOs(tv), "tvos");
  assert.equal(deviceAppleOs(phone), "ios");
  assert.equal(isRecordableDevice(tv), true);
  assert.equal(isRecordableDevice({ ...tv, state: "Shutdown" }), false);
  assert.equal(isRecordableDevice(phone), true);
});

test("picks the target that matches the device OS", () => {
  const targets = [{ platform: "ios", name: "ios" }, { platform: "ios", appleOs: "tvos" as const, name: "tv" }, { platform: "android", name: "android" }];
  assert.equal(targetForDevice(targets, "ios", "tvos")?.name, "tv");
  assert.equal(targetForDevice(targets, "ios", "ios")?.name, "ios");
  assert.equal(targetForDevice(targets, "android")?.name, "android");
  assert.equal(targetForDevice([{ platform: "ios", appleOs: "tvos" as const, name: "tv" }], "ios", "ios"), undefined);
});
