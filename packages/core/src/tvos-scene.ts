/**
 * The tvOS 27 launch crash: a tvOS 27 runtime refuses an app that has no UIScene lifecycle, so the app
 * exits right after it is launched and the test fails with an app that "is not running" and no reason.
 * The cause is in the app's own Info.plist, which is where this looks, before anything launches.
 */

/** The major version of a runtime named "tvOS 27.0", or undefined for anything else. */
export function tvosRuntimeMajor(runtime: string | undefined): number | undefined {
  const match = /^tvOS (\d+)/.exec(runtime ?? "");
  return match ? Number(match[1]) : undefined;
}

/** Why the app would exit at launch on this runtime, or undefined when nothing suggests it. */
export function tvosSceneLaunchIssue(input: { runtime: string | undefined; hasSceneManifest: boolean; appId: string }): string | undefined {
  const major = tvosRuntimeMajor(input.runtime);
  if (major === undefined || major < 27 || input.hasSceneManifest) return undefined;
  return `${input.appId} has no UIApplicationSceneManifest in its Info.plist, and tvOS 27 apps without the UIScene lifecycle exit right after they launch. Adopt UIScene (a scene delegate and a UIApplicationSceneManifest entry in Info.plist; for React Native, the UIScene setup in your AppDelegate), rebuild for the Apple TV simulator, then run again.`;
}
