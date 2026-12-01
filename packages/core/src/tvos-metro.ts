/**
 * A Debug React Native build loads its JavaScript from Metro, whose address is baked in as
 * `localhost`. On a physical Apple TV `localhost` is the TV itself, so the app opens to a red box or
 * a blank screen. The failure shows up as red-box text, not as a launch error.
 */
const METRO_FAILURE = /could not connect to the development server|unable to load script|no script url provided|no bundle url present|could not connect to metro|failed to connect to .*:8081|the request timed out.*8081|java\.net\.connectexception|connection refused.*8081/i;

export function looksLikeMetroFailure(text: string): boolean { return METRO_FAILURE.test(text); }

export const PHYSICAL_TV_METRO_HINT = "The app could not reach Metro: a Debug build on a physical Apple TV looks for it at localhost, which is the Apple TV itself. Either start Metro and point the build at this Mac's LAN IP (set RCT_METRO_HOST to it, or use `REACT_NATIVE_PACKAGER_HOSTNAME=<LAN IP> npx expo run:ios --device`), or install a Release build that embeds the JavaScript bundle.";

/** `message` with the Metro explanation appended when it describes a Metro connection failure. */
export function withMetroHint(message: string): string {
  return looksLikeMetroFailure(message) && !message.includes(PHYSICAL_TV_METRO_HINT) ? `${message} ${PHYSICAL_TV_METRO_HINT}` : message;
}
