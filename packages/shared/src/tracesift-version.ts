/** The TraceSift release Mobile Dev pins in every install command and message. */
export const TRACESIFT_VERSION = "0.8.0";
/** The oldest TraceSift CLI that can record NitroUI. */
export const TRACESIFT_MIN_VERSION = "0.8.0";

export type TraceSiftVersionState = "ok" | "update_available" | "update_required" | "missing" | "needs_init";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export const isVersion = (value: unknown): value is string => typeof value === "string" && value.length <= 64 && SEMVER.test(value);

/** Semver precedence: negative when `a` is older than `b`. Both must satisfy `isVersion`. */
export function compareVersions(a: string, b: string): number {
  const left = SEMVER.exec(a)!;
  const right = SEMVER.exec(b)!;
  for (let index = 1; index <= 3; index++) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference) return Math.sign(difference);
  }
  // A prerelease is older than the release it leads to.
  if (!left[4] || !right[4]) return left[4] ? -1 : right[4] ? 1 : 0;
  const first = left[4].split(".");
  const second = right[4].split(".");
  for (let index = 0; index < Math.max(first.length, second.length); index++) {
    const x = first[index];
    const y = second[index];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const numeric = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (numeric[0] && numeric[1]) return Math.sign(Number(x) - Number(y));
    if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** What an update installs: the registry's latest, never below the pinned release. */
export function traceSiftTargetVersion(latest?: string) {
  return latest && compareVersions(latest, TRACESIFT_VERSION) > 0 ? latest : TRACESIFT_VERSION;
}

/** An unknown installed version (a custom build, say) is not nagged about. */
export function traceSiftVersionState(installed?: string, latest?: string, reason?: string): TraceSiftVersionState {
  if (reason === "missing_cli") return "missing";
  if (reason === "needs_init") return "needs_init";
  if (!installed) return "ok";
  if (compareVersions(installed, TRACESIFT_MIN_VERSION) < 0) return "update_required";
  return compareVersions(installed, traceSiftTargetVersion(latest)) < 0 ? "update_available" : "ok";
}

/** Gates NitroUI recording only; React Native recording does not depend on the CLI version. */
export function canRecordNitro(readiness?: { status: "ready" | "setup_required"; versionState?: TraceSiftVersionState }) {
  return readiness?.status === "ready" && readiness.versionState !== "update_required";
}

export const NITRO_UPDATE_REQUIRED_MESSAGE = `NitroUI recording needs TraceSift ${TRACESIFT_MIN_VERSION} or newer. Update TraceSift to record NitroUI; React Native recording still works.`;
