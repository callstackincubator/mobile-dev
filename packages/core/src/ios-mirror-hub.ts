import type { IosVideoBatch } from "@mobile-dev/shared/ios-video.ts";
import { ExpectedOperationError } from "@mobile-dev/shared/error-reporting.ts";
import { APPLE_TV_NO_TOUCH, IosMirrorInputBusyError } from "@mobile-dev/shared/ios-mirror-errors.ts";
import { assertPhysicalAppleTvEnabled } from "./physical-apple-tv.ts";
import type { AppleOs, IosCapture, NativeCapture, NativeTouchSample } from "./ios-native-capture.ts";

type Subscriber = {
  frames: IosVideoBatch["frames"]; bytes: number; generation: number; dropped: number;
  waitingKey: boolean; delivered?: number; closed: boolean; wake?: () => void; reading: boolean;
};
type Device = {
  capture: NativeCapture; appleOs: AppleOs; subscribers: Set<Subscriber>; generation?: number; keyRequested: boolean;
  configuration?: IosVideoBatch["configuration"]; sequence: number; dropped: number;
  closed: boolean; failure?: Error; reader?: Promise<void>; input: Promise<void>;
  pointer?: { owner: Subscriber; sample: NativeTouchSample; generation: number };
};
export type MirrorHubState = { captures: number; subscribers: number; dropped: number; appleTvCaptures?: number };

export class IosMirrorHub {
  private readonly devices = new Map<string, Device>();
  private readonly operations = new Map<string, Promise<void>>();
  private readonly openNative: (udid: string, appleOs: AppleOs) => Promise<NativeCapture>;
  private readonly configured: (appleOs: AppleOs, streamClass: string) => void;
  private readonly changed: (state: MirrorHubState) => void;
  private readonly failed: (error: Error) => void;
  private disposed = false;
  private opening = 0;
  private dropped = 0;

  constructor(open: (udid: string, appleOs: AppleOs) => Promise<NativeCapture>, changed = (_state: MirrorHubState) => {}, failed = (_error: Error) => {}, configured = (_appleOs: AppleOs, _streamClass: string) => {}) {
    this.openNative = open;
    this.configured = configured;
    this.changed = changed;
    this.failed = failed;
  }

  private async exclusive<T>(udid: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(udid) ?? Promise.resolve();
    const result = previous.then(operation);
    const settled = result.then(() => {}, () => {});
    this.operations.set(udid, settled);
    try { return await result; }
    finally { if (this.operations.get(udid) === settled) this.operations.delete(udid); }
  }

  private report() {
    this.changed(this.snapshot());
  }

  async open(udid: string, appleOs: AppleOs = "ios"): Promise<IosCapture> {
    if (appleOs === "tvos") assertPhysicalAppleTvEnabled();
    return this.exclusive(udid, async () => {
      if (this.disposed) throw new Error("The shared iOS capture service has closed.");
      let device = this.devices.get(udid);
      if (device === undefined) {
        if (this.devices.size + this.opening >= 4) throw new Error("Too many physical device streams. Close another panel first.");
        this.opening++;
        let capture: NativeCapture;
        try { capture = await this.openNative(udid, appleOs); }
        finally { this.opening--; }
        if (this.disposed) { await capture.close(); throw new Error("The shared iOS capture service has closed."); }
        device = { capture, appleOs, subscribers: new Set(), sequence: 0, dropped: 0, closed: false, keyRequested: false, input: Promise.resolve() };
        this.devices.set(udid, device);
      }
      if (device.failure) throw device.failure;
      if (device.subscribers.size >= 32) throw new Error("Too many panels are mirroring this iPhone.");
      const subscriber: Subscriber = { frames: [], bytes: 0, generation: 0, dropped: 0, waitingKey: true, closed: false, reading: false };
      const shared = device;
      shared.subscribers.add(subscriber);
      // Joining requires a decodable keyframe; the hardware stream remains open.
      if (shared.reader) this.requestKeyframe(shared);
      else shared.reader = this.pump(shared);
      this.report();
      return {
        read: () => this.read(shared, subscriber),
        touch: (samples, generation) => this.touch(shared, subscriber, samples, generation),
        reset: () => this.resetSubscriber(shared, subscriber),
        close: () => this.exclusive(udid, () => this.unsubscribe(udid, shared, subscriber)),
      };
    });
  }

  private check(device: Device, subscriber: Subscriber) {
    if (subscriber.closed || device.closed) throw new Error("The shared physical iOS stream closed.");
    if (device.failure) throw device.failure;
  }

  private invalidate(subscriber: Subscriber) {
    subscriber.generation++;
    subscriber.delivered = undefined;
    subscriber.frames = [];
    subscriber.bytes = 0;
    subscriber.waitingKey = true;
  }

  private requestKeyframe(device: Device) {
    if (device.keyRequested) return;
    device.keyRequested = true;
    device.capture.requestKeyframe();
  }

  private async resetSubscriber(device: Device, subscriber: Subscriber) {
    this.check(device, subscriber);
    this.invalidate(subscriber);
    await this.releasePointer(device, subscriber);
    this.requestKeyframe(device);
  }

  private releasePointer(device: Device, subscriber: Subscriber) {
    const releasing = device.input.then(async () => {
      if (device.pointer?.owner !== subscriber) return;
      const pointer = device.pointer;
      device.pointer = undefined;
      await device.capture.touch([{ ...pointer.sample, phase: 2 }], pointer.generation);
    });
    device.input = releasing.catch(() => {});
    return releasing;
  }

  private async pump(device: Device) {
    const maxBytes = device.appleOs === "tvos" ? 16 * 1024 * 1024 : 4 * 1024 * 1024;
    try {
      while (device.closed === false) {
        const batch = await device.capture.read();
        if (device.closed) break;
        if (device.generation !== batch.generation) {
          for (const subscriber of device.subscribers) this.invalidate(subscriber);
          device.pointer = undefined;
        }
        device.generation = batch.generation;
        if (batch.configuration) {
          const { description, ...configuration } = batch.configuration;
          const encoded = description.toString("base64");
          device.configuration = { ...configuration, description: encoded };
          if (configuration.streamClass !== undefined) this.configured(device.appleOs, configuration.streamClass);
        }
        const nativeDropped = Math.max(0, batch.dropped - device.dropped);
        device.dropped = batch.dropped;
        for (const subscriber of device.subscribers) subscriber.dropped += nativeDropped;
        for (const frame of batch.frames) {
          if (frame.key) device.keyRequested = false;
          const encoded = frame.data.toString("base64");
          const delivered = { sequence: ++device.sequence, timestamp: frame.timestamp, key: frame.key, data: encoded };
          for (const subscriber of device.subscribers) {
            if (subscriber.frames.length >= 8 || subscriber.bytes + frame.data.length > maxBytes) {
              const dropped = subscriber.frames.length + 1;
              subscriber.dropped += dropped;
              this.dropped += dropped;
              this.invalidate(subscriber);
              // The panel forgets its pointer on the new generation, so lift its held gesture here.
              this.releasePointer(device, subscriber).catch(error => { if (error instanceof Error) this.failed(error); });
            }
            if (subscriber.waitingKey && frame.key === false) continue;
            if (frame.data.length > maxBytes) continue;
            subscriber.waitingKey = false;
            subscriber.frames.push(delivered);
            subscriber.bytes += frame.data.length;
          }
        }
        for (const subscriber of device.subscribers) subscriber.wake?.();
        // Yield even if a native read resolves immediately after draining its queue.
        await new Promise<void>(resolve => setImmediate(resolve));
      }
    } catch (error) {
      if (device.closed) return;
      const failure = error instanceof Error ? error : new Error("Shared physical iOS capture failed.");
      device.failure = failure;
      for (const subscriber of device.subscribers) subscriber.wake?.();
      this.failed(failure);
    }
  }

  private async read(device: Device, subscriber: Subscriber): Promise<IosVideoBatch> {
    this.check(device, subscriber);
    if (subscriber.reading) throw new Error("A physical device video read is already pending.");
    subscriber.reading = true;
    try {
      if (subscriber.waitingKey) this.requestKeyframe(device);
      if (subscriber.frames.length === 0) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 1000);
          subscriber.wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      this.check(device, subscriber);
      const frames = subscriber.frames;
      subscriber.frames = [];
      subscriber.bytes = 0;
      if (frames.some(frame => frame.key)) subscriber.delivered = subscriber.generation;
      return { generation: subscriber.generation, sequence: device.sequence, dropped: subscriber.dropped, configuration: device.configuration, frames };
    } finally { subscriber.wake = undefined; subscriber.reading = false; }
  }

  private touch(device: Device, subscriber: Subscriber, samples: NativeTouchSample[], generation: number): Promise<void> {
    const result = device.input.then(async () => {
      this.check(device, subscriber);
      if (device.appleOs === "tvos") throw new ExpectedOperationError("invalid_input", APPLE_TV_NO_TOUCH);
      if (subscriber.delivered !== generation || device.generation === undefined) throw new Error("Wait for a fresh physical iOS screen before sending input.");
      if (device.pointer && device.pointer.owner !== subscriber) throw new IosMirrorInputBusyError();
      const nativeGeneration = device.generation;
      await device.capture.touch(samples, nativeGeneration);
      // Record the pointer even if this panel was invalidated meanwhile; its queued release lifts it.
      if (device.generation !== nativeGeneration) return;
      const last = samples.at(-1);
      if (last === undefined || last.phase === 2) device.pointer = undefined;
      else device.pointer = { owner: subscriber, sample: last, generation: device.generation };
    });
    device.input = result.catch(() => {});
    return result;
  }

  private async unsubscribe(udid: string, device: Device, subscriber: Subscriber) {
    if (subscriber.closed) return;
    subscriber.closed = true;
    subscriber.wake?.();
    device.subscribers.delete(subscriber);
    try { await this.releasePointer(device, subscriber); }
    catch (error) { if (error instanceof Error) this.failed(error); }
    if (device.subscribers.size === 0) {
      device.closed = true;
      try { await device.capture.close(); await device.reader; }
      finally { this.devices.delete(udid); }
    }
    this.report();
  }

  async close() {
    this.disposed = true;
    await Promise.all(this.operations.values());
    for (const [udid, device] of this.devices) {
      const subscribers = [...device.subscribers];
      for (const subscriber of subscribers) await this.exclusive(udid, () => this.unsubscribe(udid, device, subscriber));
    }
  }

  snapshot(): MirrorHubState {
    let subscribers = 0;
    let appleTvCaptures = 0;
    for (const device of this.devices.values()) { subscribers += device.subscribers.size; if (device.appleOs === "tvos") appleTvCaptures++; }
    return { captures: this.devices.size, subscribers, dropped: this.dropped, appleTvCaptures };
  }
}
