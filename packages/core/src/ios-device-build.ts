import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { appleOsOfPlatformName, xcodeSdkSuffixes, type AppleOs } from "@mobile-dev/shared/apple-os.ts";
import type { Commands } from "./app-control/commands.ts";

/**
 * A build of the app made for physical devices, found where Xcode and Expo leave them.
 *
 * Only `*-iphoneos` products qualify: a `Debug-iphonesimulator` app has the simulator slice and no
 * provisioning profile, so it cannot run on hardware however it is installed. The newest build whose
 * `CFBundleIdentifier` matches wins. Roots are the project's own `ios/build` (`expo run:ios --device`)
 * and Xcode's DerivedData.
 */

async function modified(path: string): Promise<number> { return (await stat(path).catch(() => undefined))?.mtimeMs ?? 0; }

async function appsIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory).catch(() => [] as string[]);
  return entries.filter(name => name.endsWith(".app")).map(name => join(directory, name));
}

/** The device product directories under the build roots: `*-iphoneos`, or `*-appletvos` for an Apple TV. */
export async function deviceProductDirectories(projectPath?: string, home = homedir(), os: AppleOs = "ios", simulator = false): Promise<string[]> {
  const products: string[] = [];
  const suffixes = simulator ? [os === "tvos" ? "-appletvsimulator" : "-iphonesimulator"] : xcodeSdkSuffixes(os);
  const productsOf = async (root: string) => {
    for (const configuration of await readdir(root).catch(() => [] as string[])) {
      if (suffixes.some(suffix => configuration.endsWith(suffix))) products.push(join(root, configuration));
    }
  };
  if (projectPath) await productsOf(join(projectPath, "ios", "build", "Build", "Products"));
  const derived = join(home, "Library", "Developer", "Xcode", "DerivedData");
  for (const project of await readdir(derived).catch(() => [] as string[])) await productsOf(join(derived, project, "Build", "Products"));
  return products;
}

export function findDeviceBuild(appId: string, commands: Pick<Commands, "run">, projectPath?: string, home?: string, os: AppleOs = "ios"): Promise<string | undefined> {
  return findBuild(os, appId, commands, projectPath, home);
}

/** A simulator build (`Debug-appletvsimulator`, `Debug-iphonesimulator`) of the app, for installing on a simulator that lacks it. */
export function findSimulatorBuild(appId: string, commands: Pick<Commands, "run">, projectPath?: string, home?: string, os: AppleOs = "ios"): Promise<string | undefined> {
  return findBuild(os, appId, commands, projectPath, home, true);
}

async function findBuild(os: AppleOs, appId: string, commands: Pick<Commands, "run">, projectPath?: string, home?: string, simulator = false): Promise<string | undefined> {
  const candidates: { path: string; time: number }[] = [];
  for (const directory of await deviceProductDirectories(projectPath, home, os, simulator)) {
    for (const app of await appsIn(directory)) candidates.push({ path: app, time: await modified(app) });
  }
  candidates.sort((a, b) => b.time - a.time);
  for (const { path } of candidates) {
    try {
      const identifier = (await commands.run("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(path, "Info.plist")], { timeout: 5_000 })).trim();
      if (identifier !== appId) continue;
      // A device product directory is named for its SDK, but only the bundle says what it was built for.
      if (!simulator && await builtFor(path, commands) === (os === "tvos" ? "ios" : "tvos")) continue;
      return path;
    } catch { /* an unreadable bundle is not a match */ }
  }
  return undefined;
}

/** The OS family the bundle at `app` was built for (`DTPlatformName`), or undefined when it names none. */
async function builtFor(app: string, commands: Pick<Commands, "run">): Promise<AppleOs | undefined> {
  try { return appleOsOfPlatformName((await commands.run("/usr/bin/plutil", ["-extract", "DTPlatformName", "raw", "-o", "-", join(app, "Info.plist")], { timeout: 5_000 })).trim()); }
  catch { return undefined; }
}
