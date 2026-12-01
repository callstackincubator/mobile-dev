# Physical iOS screen capture

This Node-API 8 addon opens a private developer tunnel through the Mac's existing `usbmuxd` pairing, negotiates CoreDevice displayservice, and assembles complete HEVC access units. USB and paired Wi-Fi use the same capture path. No iPhone app or root access is required.

The phone encodes its display. The addon transfers each final compressed allocation into an external Node Buffer; its finalizer retains that allocation until JavaScript releases it. Raw pixels never cross the native/Node boundary. MCP then base64 encodes the compressed bytes, so the complete path is **not** zero copy. The panel uses WebCodecs HEVC decoding and closes every VideoFrame after drawing it.

The native queue holds at most eight frames or 4 MiB. Overflow invalidates the decoder generation, drops queued frames, and requests a fresh keyframe. Only complete access units with validated parameter sets reach Node. The capture session owns its UDP sockets, tunnel, and stream identities returned by the device. Teardown names those identities in `stopmediastream`; it never uses `stopAll=true`.

All video acknowledgments and receiver feedback use the sender port announced in the device's start response. Missing or invalid ports fail setup explicitly. Native diagnostics go to the MCP server's stderr with the `[mobile-dev:ios-mirror]` prefix: they identify queue overflows, packet discontinuities, resets, keyframe requests and recovery latency without logging frame contents. The panel console also reports decoder interruptions and received recovery keyframes.

Run `npm run test:ios-mirror -- <UDID> 30 --recovery` to force reader pauses and a reset, and verify that each produces a new decoder generation and keyframe through native capture and stdio MCP delivery. Keep the phone unlocked and its screen moving during the check; an idle display can stop emitting frames and will not overflow the queue.

Build with `npm run rebuild:ios-mirror` on an Apple Silicon Mac with Rust and Xcode command line tools. `Cargo.lock` pins all native dependencies. End users receive the prebuilt addon and need no compiler. The plugin build verifies the source and binary hashes.

Protocol transport uses [idevice](https://github.com/jkcoxson/idevice) at `a64b8867815b3da17b5c927531bdba877e8456ef` (MIT). The media parser and negotiation files are derived from idevice plus [device-hub-ios](https://github.com/JaviSoto/device-hub-ios) at `1fcdfb0a6799b62f05625d0cbb359bec57256b94`'s focused display-stream patches (MIT); see the included license files. The vendored media module is separate from our bridge/session code.

The live development check used an iPhone 17 Pro on iOS 27 over Wi-Fi. The display service is private and can change with iOS/Xcode releases; unsupported negotiation or HEVC decoder configurations fail explicitly.

Pointer input opens CoreDevice UniversalHID on the same developer tunnel after media negotiation. It discovers the touchscreen surface and serializes normalized down/move/release reports. The panel sends bounded batches through `mobile_ios_mirror_input`, carrying the video generation; stale generations and overlapping writes are rejected. Held contacts are released on stream reset, video discontinuity, overflow, and teardown. Keyboard and hardware-button input are not implemented.

Display-service rejections retain CoreDevice's localized error description through native startup and MCP. An active phone or VoIP call prevents mirroring; the panel shows the device's reason in its Screen unavailable state and retries automatically.

## Apple TV (tvOS)

**Opt-in and unverified.** Physical Apple TV support is hidden unless `MOBILE_DEV_PHYSICAL_APPLE_TV=1` is set; it has not run on real hardware and nothing creates the pairing record yet. tvOS simulators are unaffected.

`openDevice(udid, { appleOs: "tvos" })` mirrors a physical Apple TV through the same displayservice HEVC path. **None of this has run against an Apple TV**; the code was built from idevice's source and its `pair_apple_tv` and `rppairing` tools. Each hardware assumption below is a place a first real device may differ.

- **Tunnel.** An Apple TV is never on usbmuxd. The addon reads a RemotePairing record (`<udid>.plist` in `~/Library/Application Support/mobile-dev/tvos-pairing`, or `MOBILE_DEV_TVOS_PAIRING_DIR`), browses Bonjour `_remotepairing._tcp`, pair-verifies, asks for a TLS-PSK tunnel listener and runs the same software TCP stack as the iPhone path. It verifies an existing pairing and never pairs: with no record it fails with a "needs pairing" message. Nothing yet creates that record (idevice's PIN flow needs a prompt this panel does not have).
- **Discovery.** The Apple TV advertises `_remotepairing._tcp` with an `identifier` TXT equal to its UDID, or is the only one advertising. IPv4 is preferred; link-local IPv6 is skipped. No advertisement is reported as asleep.
- **No touch.** The Apple TV registers no touchscreen, so UniversalHID is never opened and `touch` is rejected. Input goes through agent-device remote presses.
- **Display service.** The same `com.apple.coredevice.displayservice` accepts the same offer and `displayId` 1. `clientSupportedFeatures` stays 140.
- **4K and HDR.** The stream can be 3840x2160 Main10 (`hvc1.2.4…`); `hvcC` declares the SPS's bit depth, the frame queue allows 16 MiB for an Apple TV (4 MiB for a phone), and the panel's decoder takes no hardware preference for 10-bit. HDR is drawn to the canvas as SDR; no colour-space or transfer metadata is read. A rejected offer is retried once with a quarter-sized bandwidth ladder, assuming that is what makes the encoder answer with a smaller or SDR stream.
- **Fallback.** A display-service or negotiation rejection is tagged `display-rejected:`. The panel then polls agent-device screenshots every two seconds or more, for at most ten minutes, with a notice. A tunnel, pairing or asleep failure never falls back.
