import test from "node:test";
import assert from "node:assert/strict";
import { LONG_PRESS_MS, MAX_PRESS_MS, appleTvIdleState, degradedNotice, degradedReason, isPhysicalAppleTv, pollScreenshots, remotePress } from "../src/apple-tv-mirror.ts";
import { decoderConfig } from "../src/ios-mirror-video.ts";
import type { PhysicalIosDevice } from "../../shared/src/ios-devices.ts";

const tv: PhysicalIosDevice = { udid: "tv-1", coreDeviceId: "33333333-3333-4333-8333-333333333333", name: "Living Room", model: "Apple TV 4K", productType: "AppleTV14,1",
  state: "connected", runtime: "tvOS 27.0", platform: "ios", kind: "physical", transportType: "localNetwork", pairingState: "paired", appleOs: "tvos" };

test("keys map to remote buttons and a hold becomes a bounded long press", () => {
  assert.deepEqual(remotePress("ArrowUp"), { button: "up" });
  assert.deepEqual(remotePress("Enter"), { button: "select" });
  assert.deepEqual(remotePress("Escape"), { button: "menu" });
  assert.deepEqual(remotePress("Enter", LONG_PRESS_MS - 1), { button: "select" });
  assert.deepEqual(remotePress("Enter", 1234.4), { button: "select", durationMs: 1234 });
  assert.deepEqual(remotePress("Enter", 60_000), { button: "select", durationMs: MAX_PRESS_MS });
  assert.equal(remotePress("KeyA"), undefined);
  assert.deepEqual(remotePress("Enter", Number.NaN), { button: "select" });
});

test("only a physical tvOS device is a physical Apple TV", () => {
  assert.equal(isPhysicalAppleTv(tv), true);
  const { appleOs: _, ...phone } = tv;
  assert.equal(isPhysicalAppleTv({ ...phone, runtime: "iOS 27.0" }), false);
  assert.equal(isPhysicalAppleTv({ udid: "sim", name: "Apple TV", state: "Booted", runtime: "tvOS 27.0" }), false);
  assert.equal(isPhysicalAppleTv(undefined), false);
});

test("asleep and unpaired Apple TVs are idle states with a hint; a connected one is not", () => {
  assert.equal(appleTvIdleState(tv), undefined);
  const asleep = appleTvIdleState({ ...tv, state: "asleep" });
  assert.equal(asleep?.title, "Living Room · Asleep");
  assert.match(asleep?.description ?? "", /Wake the Apple TV with its remote/);
  const unpaired = appleTvIdleState({ ...tv, state: "unavailable", pairingState: "unpaired" });
  assert.equal(unpaired?.title, "Living Room · Not paired");
  assert.match(unpaired?.description ?? "", /Remote App and Devices/);
  assert.equal(appleTvIdleState({ ...tv, appleOs: undefined, state: "disconnected" }), undefined);
});

test("only a display rejection degrades, and the notice names the device's reason", () => {
  assert.equal(degradedReason(new Error("display-rejected: declined")), "display-rejected: declined");
  assert.equal(degradedReason(new Error("The Apple TV is asleep.")), undefined);
  assert.equal(degradedReason(undefined), undefined);
  assert.match(degradedNotice("display-rejected: declined"), /screenshots\. \(declined\)$/);
});

test("10-bit streams take no hardware preference so a software decoder can step in", () => {
  const base = { revision: 1, width: 3840, height: 2160, codec: "hvc1.2.4.L153.B0", description: "AQ==" };
  assert.equal(decoderConfig({ ...base, bitDepth: 10 }).hardwareAcceleration, "no-preference");
  assert.equal(decoderConfig({ ...base, bitDepth: 8 }).hardwareAcceleration, "prefer-hardware");
  assert.equal(decoderConfig(base).hardwareAcceleration, "prefer-hardware");
  assert.equal(decoderConfig(base).codedWidth, 3840);
});

function image() { let closed = 0; return { bitmap: { close() { closed++; } } as unknown as ImageBitmap, get closed() { return closed; } }; }

test("screenshot polling shows each capture, closes it, and stops on abort", async () => {
  const controller = new AbortController();
  const shown: ImageBitmap[] = [];
  const bitmaps: ReturnType<typeof image>[] = [];
  let shots = 0;
  const outcome = await pollScreenshots({
    signal: controller.signal,
    shoot: async () => ({ mimeType: "image/png", data: "AA==" }),
    decode: async () => { const next = image(); bitmaps.push(next); shots++; return next.bitmap; },
    show: bitmap => { shown.push(bitmap); if (shots === 3) controller.abort(); },
    sleep: async () => {},
  });
  assert.equal(outcome, "stopped");
  assert.equal(shown.length, 3);
  assert.deepEqual(bitmaps.map(entry => entry.closed), [1, 1, 1]);
});

test("screenshot polling expires at its time bound and backs off after a slow capture", async () => {
  let clock = 0;
  const delays: number[] = [];
  const outcome = await pollScreenshots({
    signal: new AbortController().signal, intervalMs: 2000, maxMs: 10_000, now: () => clock,
    shoot: async () => { clock += 1500; return undefined; },
    show: () => assert.fail("nothing to show"),
    sleep: async ms => { delays.push(ms); clock += ms; },
  });
  assert.equal(outcome, "expired");
  assert.equal(delays[0], 3000, "twice a slow capture beats the base interval");
  assert.ok(delays.every(ms => ms >= 2000));
});

test("screenshot polling tolerates a failure, then gives up after consecutive failures", async () => {
  const controller = new AbortController();
  let calls = 0;
  let shown = 0;
  const outcome = await pollScreenshots({
    signal: controller.signal, maxMs: 1e9, sleep: async () => {},
    shoot: async () => { calls++; if (calls === 1) throw new Error("runner busy"); return { mimeType: "image/png", data: "AA==" }; },
    decode: async () => image().bitmap, show: () => { if (++shown === 2) controller.abort(); },
  });
  assert.equal(outcome, "stopped");
  assert.equal(shown, 2, "the first failure was retried");
  const failing = pollScreenshots({ signal: new AbortController().signal, maxFailures: 3, sleep: async () => {}, shoot: async () => { throw new Error("offline"); }, show: () => {} });
  await assert.rejects(failing, /offline/);
});
