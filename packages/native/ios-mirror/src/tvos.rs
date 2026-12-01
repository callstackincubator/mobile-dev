//! The network tunnel to an Apple TV. An Apple TV is never reached over usbmuxd: the Mac holds a
//! RemotePairing record for it, finds its `_remotepairing._tcp` Bonjour advertisement, pair-verifies,
//! asks the device for a TLS-PSK tunnel listener and then runs the same software TCP stack the iPhone
//! path runs over CoreDeviceProxy. Nothing here has run against hardware; see the README.

use crate::platform::{Candidate, PAIRING_REQUIRED, Stage, select_endpoint};
use idevice::{
    remote_pairing::{RemotePairingClient, RpPairingFile, RpPairingSocket, connect_tls_psk_tunnel_native},
    tcp::adapter::Adapter,
};
use std::{net::IpAddr, path::PathBuf, time::Duration};
use tokio::net::TcpStream;

pub const SERVICE_TYPE: &str = "_remotepairing._tcp.local.";
const HOST_NAME: &str = "mobile-dev";

/// The pairing record's file name: only the UDID's hex digits and dashes, so a device identifier can
/// never walk out of the pairing directory.
pub fn pairing_file_name(udid: &str) -> Option<String> {
    let safe: String = udid.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    if safe.is_empty() || safe.len() != udid.len() { return None; }
    Some(format!("{safe}.plist"))
}

pub fn pairing_path(udid: &str, directory: Option<PathBuf>) -> Option<PathBuf> {
    let name = pairing_file_name(udid)?;
    let directory = directory
        .or_else(|| std::env::var_os("MOBILE_DEV_TVOS_PAIRING_DIR").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Application Support/mobile-dev/tvos-pairing")))?;
    Some(directory.join(name))
}

/// Prefers an IPv4 address: a link-local IPv6 address needs a scope id the pairing socket lacks.
fn pick_address(addresses: impl Iterator<Item = IpAddr>) -> Option<IpAddr> {
    let all: Vec<IpAddr> = addresses.collect();
    all.iter().copied().find(IpAddr::is_ipv4).or_else(|| all.into_iter().find(|address| match address {
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) != 0xfe80,
        IpAddr::V4(_) => true,
    }))
}

async fn browse(window: Duration, udid: &str) -> Result<Vec<Candidate>, String> {
    let daemon = mdns_sd::ServiceDaemon::new().map_err(|error| format!("Could not browse for Apple TVs: {error}"))?;
    let receiver = daemon.browse(SERVICE_TYPE).map_err(|error| format!("Could not browse for Apple TVs: {error}"))?;
    let deadline = tokio::time::Instant::now() + window;
    let mut found: Vec<Candidate> = Vec::new();
    while let Ok(Ok(event)) = tokio::time::timeout_at(deadline, receiver.recv_async()).await {
        if let mdns_sd::ServiceEvent::ServiceResolved(info) = event {
            let addresses = info.get_addresses().iter().map(|address| address.to_ip_addr());
            let Some(address) = pick_address(addresses) else { continue };
            let identifier = info.get_property_val_str("identifier").map(str::to_owned);
            let candidate = Candidate { host: address.to_string(), port: info.get_port(), identifier };
            let matches_requested = candidate.identifier.as_deref().is_some_and(|identifier| identifier.replace('-', "").eq_ignore_ascii_case(&udid.replace('-', "")));
            if !found.contains(&candidate) { found.push(candidate); }
            if matches_requested { break; }
        }
    }
    let _ = daemon.shutdown();
    Ok(found)
}

/// What a connected tunnel owns. The pairing client must stay open for the tunnel's lifetime.
pub struct Tunnel {
    pub adapter: Adapter,
    pub rsd_port: u16,
    pub pairing: RemotePairingClient<RpPairingSocket<TcpStream>>,
}

pub type Failure = (Stage, String);

async fn timed<T, E: std::fmt::Display>(stage: Stage, deadline: tokio::time::Instant, operation: impl std::future::Future<Output = Result<T, E>>) -> Result<T, Failure> {
    match tokio::time::timeout_at(deadline, operation).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err((stage, error.to_string())),
        Err(_) => Err((stage, "Timed out opening the Apple TV developer connection.".into())),
    }
}

pub async fn connect(udid: &str, pairing_directory: Option<PathBuf>, deadline: tokio::time::Instant) -> Result<Tunnel, Failure> {
    let path = pairing_path(udid, pairing_directory).ok_or((Stage::Pairing, "The Apple TV identifier is not valid.".to_owned()))?;
    let mut pairing = RpPairingFile::read_from_file(&path).await.map_err(|_| (Stage::Pairing, PAIRING_REQUIRED.to_owned()))?;
    let candidates = timed(Stage::Discovery, deadline, browse(Duration::from_secs(4), udid)).await?;
    let endpoint = select_endpoint(&candidates, udid).map_err(|message| (Stage::Discovery, message))?;
    let address: IpAddr = endpoint.host.parse().map_err(|_| (Stage::Discovery, "The Apple TV advertised an invalid address.".to_owned()))?;
    let stream = timed(Stage::Pairing, deadline, TcpStream::connect((address, endpoint.port))).await?;
    let mut client = RemotePairingClient::new(RpPairingSocket::new(stream), HOST_NAME);
    // The PIN callback answers empty: this path only verifies an existing pairing and never pairs.
    let verified = client.connect(&mut pairing, async || String::new());
    timed(Stage::Pairing, deadline, verified).await.map_err(|(stage, _)| (stage, PAIRING_REQUIRED.to_owned()))?;
    let port = timed(Stage::Tunnel, deadline, client.create_tcp_listener()).await?;
    let tunnel_stream = timed(Stage::Tunnel, deadline, TcpStream::connect((address, port))).await?;
    let tunnel = timed(Stage::Tunnel, deadline, connect_tls_psk_tunnel_native(tunnel_stream, client.encryption_key())).await?;
    let info = tunnel.info.clone();
    let invalid = |_| (Stage::Tunnel, "The Apple TV returned an invalid tunnel address.".to_owned());
    let our_ip: IpAddr = info.client_address.parse().map_err(invalid)?;
    let their_ip: IpAddr = info.server_address.parse().map_err(invalid)?;
    let inner: Box<dyn idevice::ReadWrite> = Box::new(tunnel.into_inner());
    let mut adapter = Adapter::new(Box::new(inner), our_ip, their_ip);
    adapter.set_mss((info.mtu as usize).saturating_sub(60));
    Ok(Tunnel { adapter, rsd_port: info.server_rsd_port, pairing: client })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pairing_file_name_cannot_leave_its_directory() {
        assert_eq!(pairing_file_name("00008110-001A"), Some("00008110-001A.plist".to_owned()));
        assert_eq!(pairing_file_name("../etc/passwd"), None);
        assert_eq!(pairing_file_name("a/b"), None);
        assert_eq!(pairing_file_name(""), None);
        let path = pairing_path("00008110-001A", Some(PathBuf::from("/tmp/pairings"))).unwrap();
        assert_eq!(path, PathBuf::from("/tmp/pairings/00008110-001A.plist"));
    }

    #[test]
    fn prefers_ipv4_and_skips_link_local_ipv6() {
        let link_local: IpAddr = "fe80::1".parse().unwrap();
        let global: IpAddr = "fd00::2".parse().unwrap();
        let v4: IpAddr = "192.168.1.9".parse().unwrap();
        assert_eq!(pick_address([link_local, v4, global].into_iter()), Some(v4));
        assert_eq!(pick_address([link_local, global].into_iter()), Some(global));
        assert_eq!(pick_address([link_local].into_iter()), None);
    }
}
