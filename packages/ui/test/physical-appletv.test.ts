import test from "node:test";
import assert from "node:assert/strict";
import { describeDevice } from "../src/device-inventory.ts";
import { parsePhysicalIosMatrixDevices } from "../src/testing-matrix.ts";
import { physicalConnectionLabel } from "../../shared/src/ios-devices.ts";
import type { PhysicalIosDevice } from "../../shared/src/ios-devices.ts";

process.env.MOBILE_DEV_PHYSICAL_APPLE_TV = "1"; // physical Apple TV support is opt-in

const tv: PhysicalIosDevice = { udid: "00008110-000A0B1C2D3E4F00", coreDeviceId: "33333333-3333-4333-8333-333333333333", name: "Living Room", model: "Apple TV 4K (3rd generation)",
  productType: "AppleTV14,1", state: "connected", runtime: "tvOS 27.0", platform: "ios", kind: "physical", transportType: "localNetwork", pairingState: "paired", appleOs: "tvos" };
const phone: PhysicalIosDevice = { ...tv, name: "Test iPhone", model: "iPhone 17 Pro", productType: "iPhone18,1", runtime: "iOS 27.0", transportType: "wired" };
delete phone.appleOs;

test("a connected Apple TV is a tvOS device in Connected devices, marked unverified", () => {
  const option = describeDevice(tv, "ios");
  assert.equal(option.appleOs, "tvos");
  assert.equal(option.group, "Connected devices");
  assert.equal(option.unverified, true);
  assert.equal(option.running, true);
  assert.equal(option.detail, "Apple TV · Network · Unverified");
});

test("an asleep or unpaired Apple TV says so instead of Offline", () => {
  assert.match(describeDevice({ ...tv, state: "asleep" }, "ios").detail, /Asleep \(wake it with its remote\)/);
  assert.match(describeDevice({ ...tv, state: "unavailable", pairingState: "unpaired" }, "ios").detail, /Not paired/);
  assert.equal(describeDevice({ ...tv, state: "asleep" }, "ios").running, false);
});

test("a physical iPhone is described as before", () => {
  const option = describeDevice(phone, "ios");
  assert.equal(option.appleOs, "ios");
  assert.equal(option.unverified, false);
  assert.equal(option.detail, "USB");
  assert.match(describeDevice({ ...phone, state: "disconnected" }, "ios").detail, /USB · Offline/);
  assert.equal(physicalConnectionLabel("localNetwork"), "Wi-Fi");
});

test("the matrix checklist offers Apple TVs as tvOS, unverified, with their sleep state", () => {
  const [connected, asleep, unpaired, iphone] = parsePhysicalIosMatrixDevices({ physicalDevices: [tv, { ...tv, udid: "b", state: "asleep" }, { ...tv, udid: "c", state: "unavailable", pairingState: "unpaired" }, phone] });
  assert.deepEqual([connected!.appleOs, connected!.unverified, connected!.booted, connected!.connectionState], ["tvos", true, true, "Connected"]);
  assert.deepEqual([asleep!.booted, asleep!.connectionState], [false, "Asleep"]);
  assert.deepEqual([unpaired!.booted, unpaired!.connectionState], [false, "Pair this device"]);
  assert.deepEqual([iphone!.appleOs, iphone!.unverified, iphone!.connectionState], [undefined, undefined, "Connected"]);
});
