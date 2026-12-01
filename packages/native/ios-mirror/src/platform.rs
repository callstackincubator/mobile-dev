//! Apple TV (tvOS) policy for the mirror. Everything here is pure so it can be tested without hardware.
//!
//! An Apple TV differs from an iPhone in four ways the capture session must respect: it is never
//! reached over usbmuxd (it pairs over the network with RemotePairing), it has no touchscreen so there
//! is no HID surface to claim, its HEVC stream can be 4K and 10-bit, and its display service may refuse
//! a screen stream altogether, in which case the host degrades to screenshots.

use crate::queue::{MAX_BYTES, UHD_MAX_BYTES};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppleOs {
    Ios,
    Tvos,
}

impl AppleOs {
    pub fn parse(value: Option<&str>) -> Result<Self, String> {
        match value {
            None | Some("") | Some("ios") => Ok(Self::Ios),
            Some("tvos") => Ok(Self::Tvos),
            Some(other) => Err(format!("Unsupported Apple OS family: {other}.")),
        }
    }

    pub fn label(self) -> &'static str {
        match self { Self::Ios => "ios", Self::Tvos => "tvos" }
    }

    pub fn has_touchscreen(self) -> bool { self == Self::Ios }

    /// Byte bound for the native frame queue. A 4K keyframe can pass the phone bound by itself.
    pub fn queue_bytes(self) -> usize {
        match self { Self::Ios => MAX_BYTES, Self::Tvos => UHD_MAX_BYTES }
    }
}

/// A HID surface the device registered, reduced to what selection needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Surface {
    pub usage_page: Option<u64>,
    pub usage: Option<u64>,
    pub service_id: u64,
}

pub const TOUCHSCREEN_USAGE_PAGE: u64 = 0x0d;
pub const TOUCHSCREEN_USAGE: u64 = 4;

/// Picks the touchscreen surface. An iPhone must have exactly one. An Apple TV has none, and that is
/// not an error: it returns `None` and the mirror runs without touch input.
pub fn select_touchscreen(os: AppleOs, surfaces: &[Surface]) -> Result<Option<u64>, String> {
    if !os.has_touchscreen() { return Ok(None); }
    let mut touchscreens = surfaces.iter().filter(|surface| {
        surface.usage_page == Some(TOUCHSCREEN_USAGE_PAGE) && surface.usage == Some(TOUCHSCREEN_USAGE) && surface.service_id > 0
    });
    let first = touchscreens.next().ok_or("The iPhone did not register a touchscreen input surface.")?;
    if touchscreens.next().is_some() { return Err("The iPhone registered more than one touchscreen input surface.".into()); }
    Ok(Some(first.service_id))
}

pub const TOUCH_UNSUPPORTED: &str = "An Apple TV has no touchscreen. Use remote presses instead of touch.";

/// A Bonjour `_remotepairing._tcp` advertisement an Apple TV publishes while it is awake.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    pub host: String,
    pub port: u16,
    pub identifier: Option<String>,
}

fn compact(value: &str) -> String { value.replace('-', "").to_lowercase() }

pub const ASLEEP: &str = "The Apple TV is asleep or off the network. Wake it with its remote and keep it on the home screen.";
pub const PAIRING_REQUIRED: &str = "This Mac has no network pairing for the Apple TV. Pair it for remote access first.";

/// Chooses the advertisement for a device. An identifier equal to the UDID wins; otherwise a single
/// advertisement is accepted; no advertisement means the Apple TV is asleep; several unmatched ones
/// are refused rather than guessed.
pub fn select_endpoint<'a>(candidates: &'a [Candidate], udid: &str) -> Result<&'a Candidate, String> {
    let wanted = compact(udid);
    let exact = candidates.iter().find(|candidate| candidate.identifier.as_deref().map(compact).as_deref() == Some(wanted.as_str()));
    if let Some(candidate) = exact { return Ok(candidate); }
    match candidates {
        [] => Err(ASLEEP.into()),
        [only] => Ok(only),
        _ => Err("Several Apple TVs are advertising on the network and none matches this device.".into()),
    }
}

/// The stage of startup that failed, so the host can decide whether a screenshot fallback applies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Discovery,
    Pairing,
    Tunnel,
    Display,
    Negotiation,
}

/// Prefix the host reads to recognise a display-service rejection that is worth degrading for.
pub const DISPLAY_REJECTED: &str = "display-rejected:";

/// Only a tvOS display service that refuses or cannot negotiate a stream degrades to screenshots. A
/// sleeping or unpaired Apple TV has nothing to screenshot, and an iPhone keeps its explicit errors.
pub fn falls_back_to_screenshots(os: AppleOs, stage: Stage) -> bool {
    os == AppleOs::Tvos && matches!(stage, Stage::Display | Stage::Negotiation)
}

/// Marks a startup error so the host can tell it is a display-service rejection.
pub fn tag_failure(os: AppleOs, stage: Stage, message: String) -> String {
    if falls_back_to_screenshots(os, stage) { format!("{DISPLAY_REJECTED} {message}") } else { message }
}

/// Bounded schedule for the video offer: the full offer first, then one reduced-bandwidth retry. A
/// device that cannot encode 4K or HDR to the receiver then falls to an SDR or lower-resolution stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Offer {
    Full,
    Reduced,
}

pub fn offers(os: AppleOs) -> &'static [Offer] {
    match os { AppleOs::Ios => &[Offer::Full], AppleOs::Tvos => &[Offer::Full, Offer::Reduced] }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn surface(page: u64, usage: u64, id: u64) -> Surface { Surface { usage_page: Some(page), usage: Some(usage), service_id: id } }

    #[test]
    fn an_iphone_needs_exactly_one_touchscreen() {
        assert_eq!(select_touchscreen(AppleOs::Ios, &[surface(0x0d, 4, 7)]), Ok(Some(7)));
        assert!(select_touchscreen(AppleOs::Ios, &[]).is_err());
        assert!(select_touchscreen(AppleOs::Ios, &[surface(0x0d, 4, 7), surface(0x0d, 4, 8)]).is_err());
        assert!(select_touchscreen(AppleOs::Ios, &[surface(0x01, 6, 3)]).is_err());
    }

    #[test]
    fn an_apple_tv_without_a_touchscreen_is_not_an_error() {
        assert_eq!(select_touchscreen(AppleOs::Tvos, &[]), Ok(None));
        assert_eq!(select_touchscreen(AppleOs::Tvos, &[surface(0x01, 6, 3)]), Ok(None));
        // Even a stray touchscreen is ignored: the panel sends remote presses, never touch.
        assert_eq!(select_touchscreen(AppleOs::Tvos, &[surface(0x0d, 4, 7)]), Ok(None));
    }

    #[test]
    fn parses_the_apple_os_family() {
        assert_eq!(AppleOs::parse(None), Ok(AppleOs::Ios));
        assert_eq!(AppleOs::parse(Some("ios")), Ok(AppleOs::Ios));
        assert_eq!(AppleOs::parse(Some("tvos")), Ok(AppleOs::Tvos));
        assert!(AppleOs::parse(Some("watchos")).is_err());
        assert!(!AppleOs::Tvos.has_touchscreen());
        assert!(AppleOs::Tvos.queue_bytes() > AppleOs::Ios.queue_bytes());
    }

    fn candidate(host: &str, identifier: Option<&str>) -> Candidate {
        Candidate { host: host.into(), port: 49152, identifier: identifier.map(str::to_owned) }
    }

    #[test]
    fn selects_the_advertisement_for_the_device() {
        let list = [candidate("10.0.0.2", Some("AAAA")), candidate("10.0.0.3", Some("00008110-0001"))];
        assert_eq!(select_endpoint(&list, "000081100001").unwrap().host, "10.0.0.3");
        assert_eq!(select_endpoint(&list, "00008110-0001").unwrap().host, "10.0.0.3");
    }

    #[test]
    fn a_missing_advertisement_means_asleep_and_ambiguity_is_refused() {
        assert_eq!(select_endpoint(&[], "udid"), Err(ASLEEP.to_owned()));
        let only = [candidate("10.0.0.2", None)];
        assert_eq!(select_endpoint(&only, "udid").unwrap().host, "10.0.0.2");
        let many = [candidate("10.0.0.2", None), candidate("10.0.0.3", Some("other"))];
        assert!(select_endpoint(&many, "udid").is_err());
    }

    #[test]
    fn only_a_tvos_display_rejection_degrades_to_screenshots() {
        assert!(falls_back_to_screenshots(AppleOs::Tvos, Stage::Display));
        assert!(falls_back_to_screenshots(AppleOs::Tvos, Stage::Negotiation));
        for stage in [Stage::Discovery, Stage::Pairing, Stage::Tunnel] {
            assert!(!falls_back_to_screenshots(AppleOs::Tvos, stage));
        }
        for stage in [Stage::Display, Stage::Negotiation, Stage::Tunnel] {
            assert!(!falls_back_to_screenshots(AppleOs::Ios, stage));
        }
        assert_eq!(tag_failure(AppleOs::Tvos, Stage::Display, "no".into()), "display-rejected: no");
        assert_eq!(tag_failure(AppleOs::Tvos, Stage::Tunnel, "no".into()), "no");
        assert_eq!(tag_failure(AppleOs::Ios, Stage::Display, "no".into()), "no");
    }

    #[test]
    fn a_tvos_offer_retries_once_with_a_reduced_stream() {
        assert_eq!(offers(AppleOs::Ios), &[Offer::Full]);
        assert_eq!(offers(AppleOs::Tvos), &[Offer::Full, Offer::Reduced]);
    }
}
