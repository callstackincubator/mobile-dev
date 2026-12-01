import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { IosMirrorHub } from "../src/ios-mirror-hub.ts";
import type { NativeBatch, NativeCapture, NativeTouchSample } from "../src/ios-native-capture.ts";

function fixture() {
  let opens = 0;
  let closes = 0;
  let resets = 0;
  let generation = 1;
  let waiting: ((batch: NativeBatch) => void) | undefined;
  const queued: NativeBatch[] = [];
  const touches: { samples: NativeTouchSample[]; generation: number }[] = [];
  const configuration = { revision: 1, width: 400, height: 800, codec: "hvc1.1.6.L150.B0", description: Buffer.from([1]) };
  const capture: NativeCapture = {
    read() {
      const batch = queued.shift();
      if (batch) return Promise.resolve(batch);
      return new Promise(resolve => { waiting = resolve; });
    },
    async touch(samples, nativeGeneration) { touches.push({ samples, generation: nativeGeneration }); },
    requestKeyframe() { resets++; },
    async close() { closes++; waiting?.({ generation, dropped: 0, frames: [] }); },
  };
  const hub = new IosMirrorHub(async () => { opens++; return capture; });
  async function frame(key = true, empty = false, bytes = 1) {
    const frames = empty ? [] : [{ key, timestamp: 0, data: Buffer.alloc(bytes, generation) }];
    const batch: NativeBatch = { generation, dropped: 0, configuration, frames };
    if (waiting) { const deliver = waiting; waiting = undefined; deliver(batch); }
    else queued.push(batch);
    await tick();
  }
  return { hub, capture, touches, frame, get opens() { return opens; }, get closes() { return closes; }, get resets() { return resets; } };
}

test("Apple TV subscribers accept UHD keyframes while iPhone subscribers keep the smaller bound", async t => {
  process.env.MOBILE_DEV_PHYSICAL_APPLE_TV = "1";
  t.after(() => { delete process.env.MOBILE_DEV_PHYSICAL_APPLE_TV; });
  const tv = fixture();
  const phone = fixture();
  t.after(() => Promise.all([tv.hub.close(), phone.hub.close()]));
  const tvReader = await tv.hub.open("tv", "tvos");
  const phoneReader = await phone.hub.open("phone");
  const frameBytes = 4 * 1024 * 1024 + 1;
  await tv.frame(true, false, frameBytes);
  await phone.frame(true, false, frameBytes);
  assert.equal((await tvReader.read()).frames[0]?.data.length, Math.ceil(frameBytes / 3) * 4);
  assert.equal((await phoneReader.read()).frames.length, 0);
});

test("concurrent subscribers share one native capture and closing one keeps the other running", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const [a, b] = await Promise.all([f.hub.open("phone"), f.hub.open("phone")]);
  assert.equal(f.opens, 1);
  await f.frame();
  const [first, second] = await Promise.all([a.read(), b.read()]);
  assert.equal(first.frames.length, 1);
  assert.deepEqual(first, second);
  assert.equal(first.configuration?.description, "AQ==");
  await a.close();
  assert.equal(f.closes, 0);
  await f.frame(false);
  const continued = await b.read();
  assert.equal(continued.frames.length, 1);
  assert.equal(continued.frames[0].sequence, first.frames[0].sequence + 1);
  await b.close();
  assert.equal(f.closes, 1);
});

test("slow subscriber overflow is bounded and requests recovery only when it reads again", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const fast = await f.hub.open("phone");
  const slow = await f.hub.open("phone");
  await f.frame();
  const initial = await fast.read();
  const resets = f.resets;
  for (let index = 0; index < 24; index++) {
    await f.frame(false);
    const batch = await fast.read();
    assert.equal(batch.frames.length, 1);
    assert.equal(batch.generation, initial.generation);
  }
  assert.equal(f.resets, resets, "A panel that is not reading must not interrupt the healthy panel.");
  assert.ok(f.hub.snapshot().dropped > 0);
  const reading = slow.read();
  assert.equal(f.resets, resets + 1);
  await f.frame();
  const recovered = await reading;
  assert.ok(recovered.dropped > 0);
  assert.equal(recovered.frames.length, 1);
  assert.equal(recovered.frames[0].key, true);
  assert.equal(f.opens, 1);
  const resumed = await fast.read();
  assert.equal(resumed.frames[0].key, true);
  assert.equal(resumed.generation, initial.generation);
});

test("joining an active capture preserves the existing panel generation", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const a = await f.hub.open("phone");
  await f.frame();
  const initial = await a.read();
  const b = await f.hub.open("phone");
  await f.frame();
  const [continued, joined] = await Promise.all([a.read(), b.read()]);
  assert.equal(continued.generation, initial.generation);
  assert.equal(joined.frames[0].key, true);
  assert.equal(f.opens, 1);
  assert.equal(f.closes, 0);
});

test("held gestures belong to one subscriber and disconnect releases its pointer", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const a = await f.hub.open("phone");
  const b = await f.hub.open("phone");
  await f.frame();
  const first = await a.read();
  const second = await b.read();
  const down = [{ phase: 0, x: 10, y: 20, width: 400, height: 800 }];
  await a.touch(down, first.generation);
  await assert.rejects(b.touch(down, second.generation), /Another panel/);
  await a.close();
  assert.equal(f.touches.at(-1)?.samples[0].phase, 2);
  await b.touch(down, second.generation);
  assert.equal(f.touches.at(-1)?.samples[0].phase, 0);
});

test("joining and another subscriber's reset preserve a held gesture", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const a = await f.hub.open("phone");
  await f.frame();
  const first = await a.read();
  await a.touch([{ phase: 0, x: 10, y: 20, width: 400, height: 800 }], first.generation);
  const b = await f.hub.open("phone");
  await b.reset();
  assert.equal(f.touches.length, 1);
  await a.touch([{ phase: 1, x: 20, y: 30, width: 400, height: 800 }], first.generation);
  assert.equal(f.touches.at(-1)?.samples[0].phase, 1);
  await a.reset();
  assert.equal(f.touches.at(-1)?.samples[0].phase, 2);
});

test("subscriber overflow releases its held gesture without interrupting other panels", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const a = await f.hub.open("phone");
  const b = await f.hub.open("phone");
  await f.frame();
  const first = await a.read();
  const second = await b.read();
  const down = [{ phase: 0, x: 10, y: 20, width: 400, height: 800 }];
  await a.touch(down, first.generation);
  for (let index = 0; index < 10; index++) {
    await f.frame(false);
    const batch = await b.read();
    assert.equal(batch.generation, second.generation);
  }
  await b.touch(down, second.generation);
  assert.deepEqual(f.touches.map(touch => touch.samples[0].phase), [0, 2, 0]);
  assert.deepEqual(f.touches[1], { samples: [{ ...down[0], phase: 2 }], generation: 1 });
  const reading = a.read();
  await f.frame();
  const recovered = await reading;
  assert.equal(recovered.generation, first.generation + 1);
  await assert.rejects(a.touch(down, recovered.generation), /Another panel/);
  await b.touch([{ ...down[0], phase: 2 }], second.generation);
  await a.touch(down, recovered.generation);
  assert.deepEqual(f.touches.map(touch => touch.samples[0].phase), [0, 2, 0, 2, 0]);
});

test("subscriber overflow during a touch releases the gesture after the touch lands", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const a = await f.hub.open("phone");
  const b = await f.hub.open("phone");
  await f.frame();
  const first = await a.read();
  const second = await b.read();
  const send = f.capture.touch;
  let land!: () => void;
  const landed = new Promise<void>(resolve => { land = resolve; });
  f.capture.touch = async (samples, generation) => { await landed; await send(samples, generation); };
  const down = [{ phase: 0, x: 10, y: 20, width: 400, height: 800 }];
  const pressing = a.touch(down, first.generation);
  await tick();
  for (let index = 0; index < 9; index++) {
    await f.frame(false);
    await b.read();
  }
  land();
  await pressing;
  await b.touch(down, second.generation);
  assert.deepEqual(f.touches.map(touch => touch.samples[0].phase), [0, 2, 0]);
});

test("another subscriber's overflow preserves a healthy held gesture", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const a = await f.hub.open("phone");
  const b = await f.hub.open("phone");
  await f.frame();
  await a.read();
  const second = await b.read();
  await b.touch([{ phase: 0, x: 10, y: 20, width: 400, height: 800 }], second.generation);
  for (let index = 0; index < 10; index++) {
    await f.frame(false);
    await b.read();
  }
  await b.touch([{ phase: 1, x: 20, y: 30, width: 400, height: 800 }], second.generation);
  assert.deepEqual(f.touches.map(touch => touch.samples[0].phase), [0, 1]);
});

test("empty native reads during recovery coalesce keyframe requests", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  const a = await f.hub.open("phone");
  await f.frame();
  await a.read();
  const b = await f.hub.open("phone");
  const resets = f.resets;
  for (let index = 0; index < 4; index++) {
    const reads = [a.read(), b.read()];
    await f.frame(false, true);
    await Promise.all(reads);
    assert.equal(f.resets, resets);
  }
  await f.frame();
  const [first, second] = await Promise.all([a.read(), b.read()]);
  assert.equal(first.frames[0].key, true);
  assert.equal(second.frames[0].key, true);
});

test("closing a subscriber wakes pending reads and shutdown closes captures opened during startup", async () => {
  const f = fixture();
  const a = await f.hub.open("phone");
  const read = a.read();
  const rejection = assert.rejects(read, /closed/);
  await a.close();
  await rejection;
  await f.hub.close();
  let release!: (capture: NativeCapture) => void;
  const pending = new Promise<NativeCapture>(resolve => { release = resolve; });
  const hub = new IosMirrorHub(() => pending);
  const opening = hub.open("phone");
  await tick();
  const closed = hub.close();
  release(f.capture);
  await assert.rejects(opening, /closed/);
  await closed;
  assert.equal(f.closes, 2);
});

test("new subscribers wait for last native close before opening a replacement capture", async () => {
  const f = fixture();
  const a = await f.hub.open("phone");
  let release!: () => void;
  const originalClose = f.capture.close;
  f.capture.close = async () => { await new Promise<void>(resolve => { release = resolve; }); await originalClose(); };
  const closing = a.close();
  await tick();
  const opening = f.hub.open("phone");
  await tick();
  assert.equal(f.opens, 1);
  release();
  await closing;
  const b = await opening;
  assert.equal(f.opens, 2);
  f.capture.close = originalClose;
  await b.close();
  await f.hub.close();
});

test("an Apple TV capture opens as tvOS, reports its stream class and refuses touch", async t => {
  process.env.MOBILE_DEV_PHYSICAL_APPLE_TV = "1";
  t.after(() => { delete process.env.MOBILE_DEV_PHYSICAL_APPLE_TV; });
  const opened: string[] = [];
  const classes: string[] = [];
  let waiting: ((batch: NativeBatch) => void) | undefined;
  let served = false;
  const capture: NativeCapture = {
    read() {
      if (!served) { served = true; return Promise.resolve({ generation: 1, dropped: 0, configuration: { revision: 1, width: 3840, height: 2160, codec: "hvc1.2.4.L153.B0", description: Buffer.from([1]), bitDepth: 10, streamClass: "uhd-10bit" }, frames: [{ key: true, timestamp: 0, data: Buffer.from([1]) }] }); }
      return new Promise(resolve => { waiting = resolve; });
    },
    async touch() { assert.fail("an Apple TV never receives touch"); }, requestKeyframe() {}, async close() { waiting?.({ generation: 1, dropped: 0, frames: [] }); },
  };
  const hub = new IosMirrorHub(async (udid, appleOs) => { opened.push(`${udid}:${appleOs}`); return capture; }, () => {}, () => {}, (appleOs, streamClass) => classes.push(`${appleOs}:${streamClass}`));
  t.after(() => hub.close());
  const subscription = await hub.open("tv", "tvos");
  const batch = await subscription.read();
  assert.deepEqual(opened, ["tv:tvos"]);
  assert.deepEqual(classes, ["tvos:uhd-10bit"]);
  assert.equal(batch.configuration?.bitDepth, 10);
  assert.equal(batch.configuration?.streamClass, "uhd-10bit");
  assert.equal(hub.snapshot().appleTvCaptures, 1);
  await assert.rejects(subscription.touch([{ phase: 0, x: 1, y: 1, width: 2, height: 2 }], 1), /no touchscreen/);
});

test("an iPhone capture still opens as iOS by default", async t => {
  const f = fixture();
  t.after(() => f.hub.close());
  await f.hub.open("phone");
  assert.equal(f.hub.snapshot().appleTvCaptures, 0);
});

test("opening an Apple TV capture is refused while physical Apple TV support is off", async () => {
  delete process.env.MOBILE_DEV_PHYSICAL_APPLE_TV;
  const hub = new IosMirrorHub(async () => assert.fail("no capture may open"));
  await assert.rejects(hub.open("00008110-000A0B1C2D3E4F00", "tvos"), /Physical Apple TV support is disabled/);
  await hub.close();
});
