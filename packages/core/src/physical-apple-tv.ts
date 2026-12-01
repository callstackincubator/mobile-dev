import { ExpectedOperationError } from "@mobile-dev/shared/error-reporting.ts";

/** Physical Apple TV support is unverified (no hardware, no pairing flow), so it is opt-in. */
export const PHYSICAL_APPLE_TV_ENV = "MOBILE_DEV_PHYSICAL_APPLE_TV";
export const PHYSICAL_APPLE_TV_DISABLED = `Physical Apple TV support is disabled. It is unverified; set ${PHYSICAL_APPLE_TV_ENV}=1 to enable it.`;

export function physicalAppleTvEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env[PHYSICAL_APPLE_TV_ENV] === "1";
}

export function assertPhysicalAppleTvEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (!physicalAppleTvEnabled(env)) throw new ExpectedOperationError("unsupported_platform", PHYSICAL_APPLE_TV_DISABLED);
}
