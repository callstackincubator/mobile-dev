import { physicalAvailability, physicalUnavailableHint, PHYSICAL_APPLE_TV_UNVERIFIED } from "@mobile-dev/shared/ios-devices.ts";
import type { PhysicalIosDevice } from "@mobile-dev/shared/ios-devices.ts";
import { displayRejectionDetail, isDisplayRejection } from "@mobile-dev/shared/ios-mirror-errors.ts";
import { deviceAppleOs } from "@mobile-dev/shared/panel-target.ts";
import { remoteButtonForKey } from "@mobile-dev/shared/test-recording.ts";
import type { RemoteButton } from "@mobile-dev/shared/test-recording.ts";
import type { SimulatorDevice } from "@mobile-dev/shared/protocol.ts";

/** A remote key held at least this long is a long press; the hold is sent as the press's `durationMs`. */
export const LONG_PRESS_MS = 600;
/** agent-device's `tv-remote` accepts holds up to the tool's own ten-second bound. */
export const MAX_PRESS_MS = 10_000;

/**
 * The remote press a keyboard key or on-screen button stands for, with its hold. An Apple TV panel's
 * input is always a remote press: there is no touch surface to send gestures to.
 */
export function remotePress(code: string, heldMs?: number): { button: RemoteButton; durationMs?: number } | undefined {
  const button = remoteButtonForKey(code);
  if (button === undefined) return undefined;
  if (heldMs === undefined || !Number.isFinite(heldMs) || heldMs < LONG_PRESS_MS) return { button };
  return { button, durationMs: Math.min(Math.round(heldMs), MAX_PRESS_MS) };
}

export function isPhysicalAppleTv(device: SimulatorDevice | undefined): device is PhysicalIosDevice {
  return device?.kind === "physical" && device.platform === "ios" && deviceAppleOs(device) === "tvos";
}

/**
 * What the panel shows for an Apple TV that cannot be mirrored now. A sleeping or off-network one is
 * an idle state with a wake hint, not an error: it is expected to come back, and the stream reconnects
 * when the next device refresh reports it connected.
 */
export function appleTvIdleState(device: SimulatorDevice | undefined): { title: string; description: string } | undefined {
  if (!isPhysicalAppleTv(device)) return undefined;
  const availability = physicalAvailability(device);
  if (availability === "ready") return undefined;
  const hint = physicalUnavailableHint(device) ?? "";
  if (availability === "unpaired") return { title: `${device.name} · Not paired`, description: hint };
  return { title: `${device.name} · Asleep`, description: hint };
}

export const APPLE_TV_UNVERIFIED_NOTICE = PHYSICAL_APPLE_TV_UNVERIFIED;

/** The notice shown while the panel mirrors with screenshots because the Apple TV refused a video stream. */
export function degradedNotice(rejection: string): string {
  const detail = displayRejectionDetail(rejection);
  return `Live video is unavailable from this Apple TV, so the screen refreshes every few seconds from screenshots.${detail ? ` (${detail})` : ""}`;
}

/** The device's reason when a mirror open failed because the Apple TV's display service refused it. */
export function degradedReason(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return isDisplayRejection(message) ? message : undefined;
}

/**
 * The bounds of screenshot mirroring. It is the only mirror path that polls, so it is slow, backs off
 * when a capture is slow, stops after ten minutes, and gives up after repeated failures.
 */
export const SCREENSHOT_MIRROR = { intervalMs: 2000, maxMs: 10 * 60_000, maxFailures: 3 } as const;

export type Screenshot = { mimeType: string; data: string };
export type ScreenshotPollOptions = {
  shoot: (signal: AbortSignal) => Promise<Screenshot | undefined>;
  show: (image: ImageBitmap) => void;
  decode?: (shot: Screenshot) => Promise<ImageBitmap>;
  signal: AbortSignal;
  intervalMs?: number;
  maxMs?: number;
  maxFailures?: number;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

async function decodeScreenshot(shot: Screenshot): Promise<ImageBitmap> {
  const binary = atob(shot.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return createImageBitmap(new Blob([bytes], { type: shot.mimeType }));
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Polls screenshots until aborted, expired or failing. Returns "stopped" on abort and "expired" at the
 * time bound; throws the last error after `maxFailures` consecutive failures. The delay between
 * captures is the interval or twice the last capture's duration, whichever is longer, so a slow
 * device is never asked for another screenshot while the last is still the bottleneck.
 */
export async function pollScreenshots(options: ScreenshotPollOptions): Promise<"stopped" | "expired"> {
  const { signal } = options;
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? wait;
  const decode = options.decode ?? decodeScreenshot;
  const interval = options.intervalMs ?? SCREENSHOT_MIRROR.intervalMs;
  const maxMs = options.maxMs ?? SCREENSHOT_MIRROR.maxMs;
  const maxFailures = options.maxFailures ?? SCREENSHOT_MIRROR.maxFailures;
  const started = now();
  let failures = 0;
  while (!signal.aborted) {
    if (now() - started >= maxMs) return "expired";
    const begun = now();
    try {
      const shot = await options.shoot(signal);
      if (signal.aborted) break;
      if (shot !== undefined) {
        const image = await decode(shot);
        if (signal.aborted) { image.close(); break; }
        try { options.show(image); } finally { image.close(); }
      }
      failures = 0;
    } catch (error) {
      if (signal.aborted) break;
      if (++failures >= maxFailures) throw error;
    }
    await sleep(Math.max(interval, (now() - begun) * 2), signal);
  }
  return "stopped";
}
