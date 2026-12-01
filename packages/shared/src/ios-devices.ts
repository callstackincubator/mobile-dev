import { z } from "zod";

const text = z.string();
const identifier = z.uuid();
const platform = z.literal("ios");
const kind = z.literal("physical");
const transportType = text.optional();
const appleOs = z.literal("tvos").optional();

export const physicalIosDeviceSchema = z.object({
  udid: text,
  coreDeviceId: identifier,
  name: text,
  model: text,
  productType: text,
  state: text,
  runtime: text,
  platform,
  kind,
  transportType,
  pairingState: text,
  /** `tvos` for an Apple TV; absent for an iPhone or iPad. */
  appleOs,
});

export type PhysicalIosDevice = z.infer<typeof physicalIosDeviceSchema>;

/** How a physical device can be reached: Apple TVs only ever pair and connect over the network. */
export function physicalConnectionLabel(transportType: string | undefined, os: "ios" | "tvos" = "ios"): string {
  if (transportType === undefined) return "Transport not reported";
  if (transportType === "wired") return "USB";
  if (transportType === "localNetwork") return os === "tvos" ? "Network" : "Wi-Fi";
  return transportType;
}

export type PhysicalAvailability = "ready" | "asleep" | "unpaired" | "offline";

/**
 * Whether a device can be driven now, and if not why. An Apple TV that is paired but not connected is
 * asleep or off the network (it drops its tunnel when idle), which a remote press fixes; a phone in
 * the same state is simply offline. Only Apple TVs report "asleep".
 */
export function physicalAvailability(device: Pick<PhysicalIosDevice, "state" | "pairingState" | "appleOs">): PhysicalAvailability {
  if (device.pairingState !== "paired") return "unpaired";
  if (device.state === "connected") return "ready";
  return device.appleOs === "tvos" ? "asleep" : "offline";
}

/** Shown wherever a physical Apple TV is offered, until the path has been tested on hardware. */
export const PHYSICAL_APPLE_TV_UNVERIFIED = "Physical Apple TV support is unverified: it was built against devicectl output and has not been tested on an Apple TV yet.";

/** The steps that pair an Apple TV; it has no USB pairing, so none of them involve a cable. */
export const APPLE_TV_PAIRING_STEPS = "On the Apple TV open Settings → Remotes and Devices → Remote App and Devices, then in Xcode choose Window → Devices and Simulators and select it under Discovered to pair and trust this Mac. The Apple TV and this Mac must be on the same network.";

export const APPLE_TV_WAKE_HINT = "Wake the Apple TV with its remote, keep it on the home screen, and make sure it is on the same network as this Mac, then refresh Devices.";

/** Why a physical device cannot be used now, as something to do; undefined when it is ready. */
export function physicalUnavailableHint(device: Pick<PhysicalIosDevice, "name" | "state" | "pairingState" | "appleOs">): string | undefined {
  const availability = physicalAvailability(device);
  if (availability === "ready") return undefined;
  if (device.appleOs === "tvos") {
    if (availability === "unpaired") return `${device.name} is not paired with this Mac. ${APPLE_TV_PAIRING_STEPS}`;
    return `${device.name} is asleep or off the network. ${APPLE_TV_WAKE_HINT}`;
  }
  return `${device.name} is not connected and paired. Reconnect and trust this Mac, then refresh Devices.`;
}
