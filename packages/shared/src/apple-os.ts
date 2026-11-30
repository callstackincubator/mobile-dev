/** The Apple OS family a device or app runs. The e2e runner has no TV platform, so tvOS stays `platform: "ios"`. */
export type AppleOs = "ios" | "tvos";

/** The simulator runtime names a tvOS simulator, as a Baguette or simctl listing spells it ("tvOS 18.0"). */
export function isTvOSRuntime(runtime: string | undefined): boolean {
  return runtime?.startsWith("tvOS ") === true;
}

/** The OS family of a simulator runtime; anything that is not tvOS is treated as iOS. */
export function appleOsOfRuntime(runtime: string | undefined): AppleOs {
  return isTvOSRuntime(runtime) ? "tvos" : "ios";
}

/** The OS family an installed app's `DTPlatformName` names, or undefined when it names neither. */
export function appleOsOfPlatformName(name: string | undefined): AppleOs | undefined {
  if (name === "appletvsimulator" || name === "appletvos") return "tvos";
  if (name === "iphonesimulator" || name === "iphoneos") return "ios";
  return undefined;
}

/** The device product-directory suffix Xcode builds an OS family into: Debug-iphoneos, Debug-appletvos. */
export function xcodeSdkSuffixes(os: AppleOs): string[] {
  return [os === "tvos" ? "-appletvos" : "-iphoneos"];
}

/** Whether a project's native files target tvOS: a Podfile `platform :tvos` or a project `SDKROOT = appletvos`. */
export function nativeSourceTargetsTvOS(source: string, file: "podfile" | "pbxproj"): boolean {
  return file === "podfile"
    ? /^\s*platform\s+:tvos\b/m.test(source)
    : /\bSDKROOT\s*=\s*"?appletvos"?\s*;/.test(source);
}

/**
 * The target that fits a device: its platform and, on Apple platforms, its OS family. A target that
 * names no `appleOs` is an iPhone/iPad target, so a project with both an iOS and a tvOS target
 * resolves to the right one for each device.
 */
export function targetForDevice<T extends { platform?: string; appleOs?: AppleOs }>(targets: readonly T[], platform: "ios" | "android", os: AppleOs = "ios"): T | undefined {
  const onPlatform = targets.filter(target => target.platform === platform);
  if (platform === "android") return onPlatform[0];
  return onPlatform.find(target => (target.appleOs ?? "ios") === os);
}

/** Which app a device runs: an iPhone/iPad app, an Apple TV app or an Android app. A test pins one app id per key. */
export type AppKey = "ios" | "tvos" | "android";

export function appKeyOf(target: { platform: "ios" | "android"; appleOs?: AppleOs | undefined }): AppKey {
  return target.platform === "ios" && target.appleOs === "tvos" ? "tvos" : target.platform;
}

/** The engine platform an app key runs on: tvOS is driven through the iOS engine. */
export function platformOfAppKey(key: AppKey): "ios" | "android" { return key === "android" ? "android" : "ios"; }
