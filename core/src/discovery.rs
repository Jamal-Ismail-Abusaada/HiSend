//! Finds devices with a small UDP announcement. An announcement is a hint for an address and
//! never proof of who is there: the encrypted connection decides that.

use crate::engine::{spawn, Inner, Peer, PORT};
use crate::session::clean_name;
use crate::util::{hex, sha256};
use serde::{Deserialize, Serialize};
use socket2::{Domain, Protocol, Socket, Type};
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize)]
struct Beacon {
    m: String,
    id: String,
    name: String,
    kind: String,
    port: u16,
    /// Lets devices that already know us recognise us. It changes on every run.
    tag: String,
    rx: bool,
    /// True for direct answers, which must not be answered again.
    #[serde(default)]
    re: bool,
    /// Peers asked to connect to us, because we cannot reach them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    call: Vec<String>,
}

pub fn tag(device_id: &str, run_id: &str) -> String {
    hex(&sha256(&[b"HS1-tag", device_id.as_bytes(), run_id.as_bytes()])[..8])
}

fn interfaces() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(v4) => {
                let broadcast = v4.broadcast.unwrap_or_else(|| Ipv4Addr::from(u32::from(v4.ip) | !u32::from(v4.netmask)));
                (v4.ip.is_private() || v4.ip.is_link_local()).then_some((v4.ip, broadcast))
            }
            _ => None,
        })
        .collect()
}

pub fn addresses() -> Vec<String> {
    interfaces().iter().filter(|(ip, _)| ip.is_private()).map(|(ip, _)| ip.to_string()).collect()
}

fn socket() -> io::Result<UdpSocket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_reuse_address(true)?;
    socket.set_broadcast(true)?;
    let any = |port| SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port));
    socket.bind(&any(PORT).into()).or_else(|_| socket.bind(&any(0).into()))?;
    let socket: UdpSocket = socket.into();
    socket.set_read_timeout(Some(Duration::from_millis(500)))?;
    Ok(socket)
}

fn beacon(inner: &Inner, reply: bool) -> Option<Vec<u8>> {
    let state = inner.state.lock().unwrap();
    if !state.active && !state.receiving && state.calls.is_empty() {
        return None;
    }
    serde_json::to_vec(&Beacon {
        m: "HS1".into(),
        id: inner.run_id.clone(),
        name: state.name.clone(),
        kind: inner.kind.clone(),
        port: inner.port,
        tag: tag(&hex(&inner.identity.fingerprint), &inner.run_id),
        rx: state.receiving,
        re: reply,
        call: state.calls.keys().take(8).cloned().collect(),
    })
    .ok()
}

pub fn start(inner: Arc<Inner>) -> io::Result<()> {
    let listen = socket()?;
    let announce = listen.try_clone()?;
    let sender = inner.clone();
    spawn("hs-announce", move || {
        let mut round = 0u32;
        while !sender.stop.load(SeqCst) {
            sender.housekeeping();
            // In the background we mostly just answer others. Announcing rarely saves battery.
            round += 1;
            let quiet = {
                let state = sender.state.lock().unwrap();
                !state.active && state.calls.is_empty() && round % 4 != 0
            };
            if let Some(bytes) = beacon(&sender, false).filter(|_| !quiet) {
                // One packet per network, so a virtual adapter cannot swallow the only one.
                for (_, broadcast) in interfaces() {
                    let _ = announce.send_to(&bytes, (broadcast, PORT));
                }
            }
            std::thread::sleep(Duration::from_millis(1500));
        }
    });
    spawn("hs-listen", move || {
        let mut buf = [0u8; 2048];
        let mut called: Option<(String, Instant)> = None;
        while !inner.stop.load(SeqCst) {
            let (len, from) = match listen.recv_from(&mut buf) {
                Ok(ok) => ok,
                Err(e) => {
                    // Windows reports an unrelated "port unreachable" here; it is harmless.
                    if !matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    continue;
                }
            };
            let Ok(b) = serde_json::from_slice::<Beacon>(&buf[..len]) else { continue };
            let local = matches!(from.ip(), IpAddr::V4(ip) if ip.is_private() || ip.is_link_local());
            if b.m != "HS1" || b.id == inner.run_id || b.id.len() != 16 || !local {
                continue;
            }
            let addr = SocketAddr::new(from.ip(), b.port);
            heard(&inner, &b, addr);
            if !b.re {
                // Answering directly also gets through where broadcasts reach only one way.
                if let Some(bytes) = beacon(&inner, true) {
                    let _ = listen.send_to(&bytes, from);
                }
            }
            if b.call.contains(&inner.run_id) && inner.state.lock().unwrap().receiving {
                let recent = called.as_ref().is_some_and(|(id, at)| *id == b.id && at.elapsed() < Duration::from_secs(3));
                if !recent {
                    called = Some((b.id.clone(), Instant::now()));
                    inner.call_back(addr);
                }
            }
        }
    });
    Ok(())
}

fn heard(inner: &Inner, b: &Beacon, addr: SocketAddr) {
    let mut state = inner.state.lock().unwrap();
    let device = state.device_by_tag(&b.id, &b.tag).map(|d| d.id.clone());
    let name = clean_name(&b.name);
    let same = state.peers.get(&b.id).is_some_and(|p| p.name == name && p.addr == addr && p.receiving == b.rx && p.device == device);
    if same {
        if let Some(p) = state.peers.get_mut(&b.id) {
            p.seen = Instant::now();
        }
        return;
    }
    // A flood of fake announcements must not grow memory without end.
    if state.peers.len() >= 64 && !state.peers.contains_key(&b.id) {
        return;
    }
    let kind = if matches!(b.kind.as_str(), "phone" | "tablet" | "computer") { b.kind.clone() } else { "computer".into() };
    state.peers.insert(b.id.clone(), Peer { name, kind, addr, receiving: b.rx, device, seen: Instant::now(), manual: false });
    inner.touch(&mut state);
}
