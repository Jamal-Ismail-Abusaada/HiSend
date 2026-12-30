//! State shared by every connection, and the small command surface the apps use.

use crate::discovery;
use crate::identity::Identity;
use crate::names::Target;
use crate::session::{self, clean_name, Hello, Job, MAX_TEXT};
use crate::store::Store;
use crate::util::{hex, now_ms, random, sha256};
use crate::wire::{End, Link, R};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{self, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering::SeqCst};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

pub const PORT: u16 = 47655;
const HISTORY: usize = 100;
const FILES_SHOWN: usize = 200;
const RETRY_FOR: Duration = Duration::from_secs(10 * 60);

pub struct Config {
    /// Private folder for the identity, trusted devices and history.
    pub data_dir: PathBuf,
    /// Used on first run only, later the saved name wins.
    pub name: String,
    /// "phone", "tablet" or "computer".
    pub kind: String,
    pub port: u16,
    pub discovery: bool,
    pub store: Arc<dyn Store>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SendItem {
    pub path: String,
    pub size: u64,
    #[serde(default)]
    pub modified_ms: u64,
    /// A file path on computers, a content address on Android.
    pub source: String,
}
pub(crate) type Item = SendItem;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Trust {
    Known,
    Mine,
    Blocked,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Device {
    /// Certificate fingerprint in hex.
    pub id: String,
    pub name: String,
    pub kind: String,
    pub trust: Trust,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct FileView {
    pub name: String,
    pub size: u64,
    /// Name on disk after saving. Differs from `name` only when it had to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct View {
    pub id: String,
    pub out: bool,
    pub peer: String,
    pub device: String,
    pub kind: String,
    /// connecting, pairing, compare, waiting, request, active, paused, checking, lost,
    /// done, declined, cancelled, failed
    pub status: String,
    pub code: Option<String>,
    pub count: usize,
    pub total: u64,
    pub done: u64,
    pub done_files: usize,
    pub current: String,
    pub rate: u64,
    pub files: Vec<FileView>,
    pub text: Option<String>,
    pub error: Option<String>,
    pub created: u64,
}

#[derive(Default)]
pub(crate) struct Progress {
    pub next: usize,
    pub offset: u64,
}

#[derive(Default)]
pub(crate) struct Ctl {
    pub cancel: AtomicBool,
    pub pause: AtomicBool,
    /// 0 nothing yet, 1 yes, 2 no.
    pub answer: AtomicU8,
    pub epoch: AtomicU64,
    live: AtomicUsize,
    pub progress: Mutex<Progress>,
}
pub(crate) struct Live<'a>(&'a Ctl);
impl Ctl {
    pub fn enter(&self) -> Live<'_> {
        self.live.fetch_add(1, SeqCst);
        Live(self)
    }
}
impl Drop for Live<'_> {
    fn drop(&mut self) {
        self.0.live.fetch_sub(1, SeqCst);
    }
}

struct Transfer {
    view: View,
    ctl: Arc<Ctl>,
    /// Incoming only: what is needed to recognise the same transfer after a lost connection.
    wire_id: String,
    manifest: [u8; 32],
    items: Arc<Vec<Item>>,
    accepted: bool,
    lost_at: Option<Instant>,
}

#[derive(Clone)]
pub(crate) struct Peer {
    pub name: String,
    pub kind: String,
    pub addr: SocketAddr,
    pub receiving: bool,
    pub device: Option<String>,
    pub seen: Instant,
    pub manual: bool,
}

pub(crate) struct State {
    version: u64,
    pub name: String,
    pub receiving: bool,
    pub active: bool,
    devices: Vec<Device>,
    transfers: Vec<Transfer>,
    history: Vec<View>,
    pub peers: HashMap<String, Peer>,
    /// Peers we want to be called back by, because a firewall blocks us from calling them.
    pub calls: HashMap<String, mpsc::Sender<(Link, Hello)>>,
    attempts: Vec<Instant>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Saved {
    name: String,
    receiving: bool,
    devices: Vec<Device>,
    history: Vec<View>,
}

fn over(status: &str) -> bool {
    matches!(status, "done" | "declined" | "cancelled" | "failed")
}

impl State {
    pub fn trust_of(&self, fingerprint: &[u8; 32]) -> Option<Trust> {
        let id = hex(fingerprint);
        self.devices.iter().find(|d| d.id == id).map(|d| d.trust)
    }
    /// Finds which saved device a discovery tag belongs to. Strangers cannot do this.
    pub fn device_by_tag(&self, run_id: &str, tag: &str) -> Option<&Device> {
        self.devices.iter().find(|d| discovery::tag(&d.id, run_id) == tag)
    }
    pub fn count_attempt(&mut self) -> R<()> {
        self.attempts.retain(|t| t.elapsed() < Duration::from_secs(120));
        if self.attempts.len() >= 3 {
            return Err(End::Stop("too_many_tries"));
        }
        self.attempts.push(Instant::now());
        Ok(())
    }
    pub fn attempt_succeeded(&mut self) {
        self.attempts.pop();
    }
}

pub(crate) struct Inner {
    data_dir: PathBuf,
    pub kind: String,
    pub target: Target,
    pub store: Arc<dyn Store>,
    pub identity: Identity,
    pub run_id: String,
    pub port: u16,
    pub state: Mutex<State>,
    changed: Condvar,
    pub stop: AtomicBool,
    inbound: AtomicUsize,
}

impl Inner {
    pub fn touch(&self, state: &mut MutexGuard<'_, State>) {
        state.version += 1;
        self.changed.notify_all();
    }

    pub fn update(&self, key: &str, change: impl FnOnce(&mut View)) {
        let mut state = self.state.lock().unwrap();
        if let Some(t) = state.transfers.iter_mut().find(|t| t.view.id == key) {
            change(&mut t.view);
            self.touch(&mut state);
        }
    }

    /// Records a detail without waking the UI, which would be wasteful per tiny file.
    pub fn update_quiet(&self, key: &str, change: impl FnOnce(&mut View)) {
        let mut state = self.state.lock().unwrap();
        if let Some(t) = state.transfers.iter_mut().find(|t| t.view.id == key) {
            change(&mut t.view);
        }
    }

    pub fn remember(&self, fingerprint: &[u8; 32], name: &str, kind: &str, trust: Option<Trust>) {
        let id = hex(fingerprint);
        let mut state = self.state.lock().unwrap();
        match state.devices.iter_mut().find(|d| d.id == id) {
            Some(d) => {
                d.name = name.into();
                d.kind = kind.into();
                if let Some(trust) = trust {
                    d.trust = trust;
                }
            }
            None => state.devices.push(Device { id, name: name.into(), kind: kind.into(), trust: trust.unwrap_or(Trust::Known) }),
        }
        self.touch(&mut state);
        self.save(&state);
    }

    fn save(&self, state: &State) {
        let saved = Saved { name: state.name.clone(), receiving: state.receiving, devices: state.devices.clone(), history: state.history.clone() };
        let write = || -> io::Result<()> {
            let temp = self.data_dir.join("state.tmp");
            let mut file = std::fs::File::create(&temp)?;
            file.write_all(&serde_json::to_vec(&saved)?)?;
            file.sync_all()?;
            std::fs::rename(temp, self.data_dir.join("state.json"))
        };
        let _ = write();
    }

    // ---- incoming transfers, called by the session

    pub fn add_incoming(&self, peer: &[u8; 32], hello: &Hello, status: &str) -> Option<(String, Arc<Ctl>)> {
        let mut state = self.state.lock().unwrap();
        let open = state.transfers.iter().filter(|t| !t.view.out && !t.accepted && !over(&t.view.status)).count();
        if open >= 3 {
            return None;
        }
        let view = View {
            id: hex(&random::<8>()),
            peer: hello.name.clone(),
            device: hex(peer),
            kind: hello.kind.clone(),
            status: status.into(),
            created: now_ms(),
            ..View::default()
        };
        let key = view.id.clone();
        let ctl = Arc::new(Ctl::default());
        state.transfers.push(Transfer { view, ctl: ctl.clone(), wire_id: String::new(), manifest: [0; 32], items: Arc::default(), accepted: false, lost_at: None });
        self.touch(&mut state);
        Some((key, ctl))
    }

    pub fn describe_incoming(&self, key: &str, wire_id: &str, manifest: [u8; 32], items: &[Item], total: u64, text: Option<String>) {
        let mut state = self.state.lock().unwrap();
        if let Some(t) = state.transfers.iter_mut().find(|t| t.view.id == key) {
            t.wire_id = wire_id.into();
            t.manifest = manifest;
            t.view.files = file_views(items);
            t.view.count = items.len();
            t.view.total = total;
            t.view.text = text;
            t.items = Arc::new(items.to_vec());
            self.touch(&mut state);
        }
    }

    pub fn mark_accepted(&self, key: &str) {
        let mut state = self.state.lock().unwrap();
        if let Some(t) = state.transfers.iter_mut().find(|t| t.view.id == key) {
            t.accepted = true;
        }
    }

    pub fn items_of(&self, key: &str) -> Arc<Vec<Item>> {
        let state = self.state.lock().unwrap();
        state.transfers.iter().find(|t| t.view.id == key).map(|t| t.items.clone()).unwrap_or_default()
    }

    pub fn find_resumable(&self, peer: &[u8; 32], wire_id: &str, manifest: &[u8; 32]) -> Option<(String, Arc<Ctl>, Arc<Vec<Item>>)> {
        let device = hex(peer);
        let state = self.state.lock().unwrap();
        state
            .transfers
            .iter()
            .find(|t| t.accepted && !t.view.out && t.view.device == device && t.wire_id == wire_id && &t.manifest == manifest && matches!(t.view.status.as_str(), "active" | "paused" | "lost" | "done"))
            .map(|t| (t.view.id.clone(), t.ctl.clone(), t.items.clone()))
    }

    pub fn was_ended(&self, peer: &[u8; 32], wire_id: &str) -> bool {
        let device = hex(peer);
        let state = self.state.lock().unwrap();
        state.transfers.iter().any(|t| !t.view.out && t.view.device == device && t.wire_id == wire_id && over(&t.view.status))
    }

    pub fn file_saved(&self, key: &str, index: usize, saved: String) {
        self.update_quiet(key, |v| {
            v.done_files = index + 1;
            if let Some(f) = v.files.get_mut(index) {
                f.saved = Some(saved);
            }
        });
    }

    pub fn finish_incoming(&self, key: &str, result: R<()>) {
        let mut state = self.state.lock().unwrap();
        let Some(t) = state.transfers.iter_mut().find(|t| t.view.id == key) else { return };
        match result {
            Err(End::Lost(_)) if t.accepted => {
                // Another connection may already have taken over.
                if t.ctl.live.load(SeqCst) == 0 && !over(&t.view.status) {
                    t.view.status = "lost".into();
                    t.view.rate = 0;
                    t.lost_at = Some(Instant::now());
                }
                self.touch(&mut state);
            }
            result => {
                let folder = storage_id(&t.view.device, &t.wire_id);
                let ok = result.is_ok();
                self.close(&mut state, key, result);
                drop(state);
                if !ok {
                    self.store.abort(&folder);
                }
            }
        }
    }

    fn close(&self, state: &mut MutexGuard<'_, State>, key: &str, result: R<()>) {
        let Some(t) = state.transfers.iter_mut().find(|t| t.view.id == key) else { return };
        if over(&t.view.status) {
            return;
        }
        let v = &mut t.view;
        v.rate = 0;
        v.code = None;
        v.current.clear();
        match result {
            Ok(()) => {
                v.status = "done".into();
                v.done = v.total;
                v.done_files = v.count;
            }
            Err(End::Stop(code @ ("cancelled" | "cancelled_by_peer"))) => {
                v.status = "cancelled".into();
                v.error = Some(code.into());
            }
            Err(End::Stop("declined")) => v.status = "declined".into(),
            Err(End::Stop(code)) => {
                v.status = "failed".into();
                v.error = Some(code.into());
            }
            Err(End::Lost(_)) => {
                v.status = "failed".into();
                v.error = Some("connection_lost".into());
            }
        }
        let mut past = v.clone();
        // Shared text can be private. It stays on screen now but is not written to disk.
        past.text = None;
        past.files.truncate(20);
        // A stranger who never got as far as a real request leaves no trace.
        if v.out || t.accepted || !v.files.is_empty() {
            state.history.push(past);
            let extra = state.history.len().saturating_sub(HISTORY);
            state.history.drain(..extra);
        }
        self.touch(state);
        self.save(state);
    }

    /// Called every couple of seconds by discovery.
    pub fn housekeeping(&self) {
        let mut state = self.state.lock().unwrap();
        let peers = state.peers.len();
        state.peers.retain(|_, p| p.manual || p.seen.elapsed() < Duration::from_secs(8));
        if state.peers.len() != peers {
            self.touch(&mut state);
        }
        let expired: Vec<(String, String)> = state
            .transfers
            .iter()
            .filter(|t| t.view.status == "lost" && t.lost_at.is_some_and(|at| at.elapsed() > RETRY_FOR))
            .map(|t| (t.view.id.clone(), storage_id(&t.view.device, &t.wire_id)))
            .collect();
        for (key, _) in &expired {
            self.close(&mut state, key, Err(End::Lost(String::new())));
        }
        drop(state);
        for (_, folder) in expired {
            self.store.abort(&folder);
        }
    }

    // ---- connections

    /// Calls a peer that asked for it (it wants to send, but cannot reach us directly).
    pub fn call_back(self: &Arc<Self>, addr: SocketAddr) {
        let inner = self.clone();
        spawn("hs-callback", move || {
            let run = || -> R<(Link, Hello)> {
                let sock = TcpStream::connect_timeout(&addr, Duration::from_secs(3))?;
                let mut link = Link::dial(sock, &inner.identity)?;
                let hello = session::greet_as_dialer(&inner, &mut link, "receive")?;
                Ok((link, hello))
            };
            if let Ok((link, hello)) = run() {
                session::receive_session(&inner, link, hello);
            }
        });
    }

    fn accept_loop(self: Arc<Self>, listener: TcpListener) {
        for sock in listener.incoming() {
            if self.stop.load(SeqCst) {
                return;
            }
            let Ok(sock) = sock else {
                thread::sleep(Duration::from_millis(50));
                continue;
            };
            if self.inbound.fetch_add(1, SeqCst) >= 24 {
                self.inbound.fetch_sub(1, SeqCst);
                continue;
            }
            let inner = self.clone();
            spawn("hs-inbound", move || {
                let _ = inner.inbound(sock);
                inner.inbound.fetch_sub(1, SeqCst);
            });
        }
    }

    fn inbound(self: &Arc<Self>, sock: TcpStream) -> R<()> {
        let mut link = Link::accept(sock, &self.identity)?;
        let hello = session::read_greeting(self, &mut link)?;
        if hello.role == "receive" {
            // Somebody answering a call of ours. Anyone else is simply dropped.
            let Some(waiting) = self.state.lock().unwrap().calls.remove(&hello.id) else { return Ok(()) };
            session::answer_greeting(self, &mut link)?;
            let _ = waiting.send((link, hello));
        } else {
            session::answer_greeting(self, &mut link)?;
            session::receive_session(self, link, hello);
        }
        Ok(())
    }

    fn connect(&self, ctl: &Ctl, peer_id: &str, device: &Option<String>, last: &mut SocketAddr) -> R<(Link, Hello)> {
        // The peer may have restarted or changed address since it was picked.
        let (id, manual) = {
            let state = self.state.lock().unwrap();
            let found = state.peers.get_key_value(peer_id).or_else(|| state.peers.iter().find(|(_, p)| device.is_some() && &p.device == device));
            match found {
                Some((id, p)) => {
                    *last = p.addr;
                    (id.clone(), p.manual)
                }
                None => (peer_id.to_string(), false),
            }
        };
        let direct = TcpStream::connect_timeout(last, Duration::from_millis(1500)).map_err(End::from).and_then(|sock| {
            let mut link = Link::dial(sock, &self.identity)?;
            let hello = session::greet_as_dialer(self, &mut link, "send")?;
            Ok((link, hello))
        });
        let error = match direct {
            Ok(ok) => return self.expect_device(ok, device),
            Err(End::Stop(code)) => return Err(End::Stop(code)),
            Err(e) => e,
        };
        if manual {
            return Err(error);
        }
        let (tx, rx) = mpsc::channel();
        self.state.lock().unwrap().calls.insert(id.clone(), tx);
        let deadline = Instant::now() + Duration::from_secs(7);
        let mut result = Err(error);
        while Instant::now() < deadline && !ctl.cancel.load(SeqCst) {
            if let Ok(ok) = rx.recv_timeout(Duration::from_millis(100)) {
                result = Ok(ok);
                break;
            }
        }
        self.state.lock().unwrap().calls.remove(&id);
        self.expect_device(result?, device)
    }

    /// The list said "this is your laptop", so the key must be your laptop's key.
    fn expect_device(&self, (link, hello): (Link, Hello), device: &Option<String>) -> R<(Link, Hello)> {
        if device.as_ref().is_some_and(|d| *d != hex(&link.peer)) {
            return Err(End::Stop("not_same_device"));
        }
        Ok((link, hello))
    }

    fn run_send(self: Arc<Self>, ctl: Arc<Ctl>, job: Job, peer_id: String, mut device: Option<String>, mut addr: SocketAddr) {
        let started = Instant::now();
        let mut lost_at: Option<Instant> = None;
        let mut accepted = false;
        let result = loop {
            if ctl.cancel.load(SeqCst) {
                break Err(End::Stop("cancelled"));
            }
            let mut connected = false;
            let attempt = self.connect(&ctl, &peer_id, &device, &mut addr).and_then(|(link, hello)| {
                connected = true;
                let id = hex(&link.peer);
                self.update(&job.key, |v| {
                    v.peer = hello.name.clone();
                    v.kind = hello.kind.clone();
                    v.device = id.clone();
                });
                // From now on only this key can continue the transfer.
                device = Some(id);
                session::send_session(&self, &ctl, &job, link, &hello, &mut accepted)
            });
            match attempt {
                Ok(()) => break Ok(()),
                Err(End::Stop(code)) => break Err(End::Stop(code)),
                Err(End::Lost(why)) => {
                    if !accepted {
                        if connected {
                            break Err(End::Lost(why));
                        }
                        if started.elapsed() > Duration::from_secs(15) {
                            break Err(End::Stop("unreachable"));
                        }
                    } else {
                        if connected || lost_at.is_none() {
                            lost_at = Some(Instant::now());
                        }
                        if lost_at.is_some_and(|at| at.elapsed() > RETRY_FOR) {
                            break Err(End::Lost(why));
                        }
                        self.update(&job.key, |v| {
                            v.status = "lost".into();
                            v.rate = 0;
                        });
                    }
                }
            }
            for _ in 0..10 {
                if !ctl.cancel.load(SeqCst) {
                    thread::sleep(Duration::from_millis(100));
                }
            }
        };
        let mut state = self.state.lock().unwrap();
        self.close(&mut state, &job.key, result);
    }
}

pub(crate) fn storage_id(device: &str, wire_id: &str) -> String {
    hex(&sha256(&[device.as_bytes(), b"/", wire_id.as_bytes()])[..12])
}

fn file_views(items: &[Item]) -> Vec<FileView> {
    items.iter().take(FILES_SHOWN).map(|i| FileView { name: i.path.clone(), size: i.size, saved: None }).collect()
}

pub(crate) fn spawn(name: &str, run: impl FnOnce() + Send + 'static) {
    let _ = thread::Builder::new().name(name.into()).stack_size(1024 * 1024).spawn(run);
}

/// Everything an app can ask for. Both apps speak this, as JSON.
#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    Send { peer: String, #[serde(default)] items: Vec<SendItem>, #[serde(default)] text: Option<String> },
    /// Answers "same number?" on the sender and "accept?" on the receiver.
    Answer { id: String, yes: bool },
    Pause { id: String, on: bool },
    Cancel { id: String },
    Dismiss { id: String },
    Name { name: String },
    Receiving { on: bool },
    /// False when the app is in the background and not receiving: stop announcing.
    Active { on: bool },
    /// "known", "mine", "blocked" or "forget".
    Trust { device: String, level: String },
    Address { address: String },
    ClearHistory,
}

pub struct Engine {
    inner: Arc<Inner>,
}

impl Engine {
    pub fn start(cfg: Config) -> io::Result<Self> {
        std::fs::create_dir_all(&cfg.data_dir)?;
        let identity = Identity::load_or_create(&cfg.data_dir)?;
        let saved: Saved = std::fs::read(cfg.data_dir.join("state.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        // The usual port may be taken; discovery announces whichever one we got.
        let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, cfg.port)).or_else(|_| TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)))?;
        let port = listener.local_addr()?.port();
        let inner = Arc::new(Inner {
            data_dir: cfg.data_dir,
            kind: cfg.kind,
            target: Target::current(),
            store: cfg.store,
            identity,
            run_id: hex(&random::<8>()),
            port,
            state: Mutex::new(State {
                version: 1,
                name: if saved.name.is_empty() { clean_name(&cfg.name) } else { saved.name },
                receiving: saved.receiving,
                active: true,
                devices: saved.devices,
                transfers: Vec::new(),
                history: saved.history,
                peers: HashMap::new(),
                calls: HashMap::new(),
                attempts: Vec::new(),
            }),
            changed: Condvar::new(),
            stop: AtomicBool::new(false),
            inbound: AtomicUsize::new(0),
        });
        let accepting = inner.clone();
        spawn("hs-accept", move || accepting.accept_loop(listener));
        if cfg.discovery {
            discovery::start(inner.clone())?;
        }
        Ok(Self { inner })
    }

    pub fn port(&self) -> u16 {
        self.inner.port
    }

    /// Blocks until something changed after `since`, or `timeout`. Returns the whole state as JSON.
    pub fn wait(&self, since: u64, timeout: Duration) -> String {
        let state = self.inner.state.lock().unwrap();
        let (state, _) = self.inner.changed.wait_timeout_while(state, timeout, |s| s.version <= since).unwrap();
        self.snapshot(&state)
    }

    fn snapshot(&self, state: &State) -> String {
        let mut peers: Vec<_> = state
            .peers
            .iter()
            .filter(|(_, p)| p.receiving)
            .filter_map(|(id, p)| {
                let trust = p.device.as_ref().and_then(|d| state.devices.iter().find(|x| &x.id == d)).map(|d| d.trust);
                (trust != Some(Trust::Blocked)).then(|| serde_json::json!({ "id": id, "name": p.name, "kind": p.kind, "trust": trust }))
            })
            .collect();
        peers.sort_by_key(|p| (p["trust"] != "mine", p["trust"].is_null(), p["name"].to_string(), p["id"].to_string()));
        let transfers: Vec<&View> = state.transfers.iter().rev().map(|t| &t.view).collect();
        let history: Vec<&View> = state.history.iter().rev().collect();
        serde_json::json!({
            "version": state.version,
            "me": { "name": state.name, "kind": self.inner.kind, "receiving": state.receiving, "port": self.inner.port, "addresses": discovery::addresses() },
            "peers": peers, "transfers": transfers, "devices": state.devices, "history": history,
        })
        .to_string()
    }

    /// Runs one JSON command. Returns `{"ok":true}` or `{"error":"code"}`.
    pub fn command(&self, json: &str) -> String {
        let result = serde_json::from_str(json).map_err(|_| "bad_command").and_then(|c| self.run(c));
        match result {
            Ok(id) => serde_json::json!({ "ok": true, "id": id }),
            Err(code) => serde_json::json!({ "error": code }),
        }
        .to_string()
    }

    fn run(&self, command: Command) -> Result<Option<String>, &'static str> {
        let inner = &self.inner;
        let mut state = inner.state.lock().unwrap();
        match command {
            Command::Send { peer, items, text } => {
                drop(state);
                return self.send(peer, items, text).map(Some);
            }
            Command::Answer { id, yes } => {
                let t = state.transfers.iter().find(|t| t.view.id == id).ok_or("not_found")?;
                t.ctl.answer.store(if yes { 1 } else { 2 }, SeqCst);
            }
            Command::Pause { id, on } => {
                let t = state.transfers.iter().find(|t| t.view.id == id && t.view.out).ok_or("not_found")?;
                t.ctl.pause.store(on, SeqCst);
            }
            Command::Cancel { id } => {
                let t = state.transfers.iter().find(|t| t.view.id == id).ok_or("not_found")?;
                t.ctl.cancel.store(true, SeqCst);
                // Nobody is connected while an incoming transfer is lost, so end it here.
                if !t.view.out && t.view.status == "lost" {
                    let folder = storage_id(&t.view.device, &t.wire_id);
                    inner.close(&mut state, &id, Err(End::Stop("cancelled")));
                    drop(state);
                    inner.store.abort(&folder);
                    return Ok(None);
                }
            }
            Command::Dismiss { id } => state.transfers.retain(|t| t.view.id != id || !over(&t.view.status)),
            Command::Name { name } => {
                state.name = clean_name(&name);
                inner.save(&state);
            }
            Command::Receiving { on } => {
                state.receiving = on;
                inner.save(&state);
            }
            Command::Active { on } => state.active = on,
            Command::Trust { device, level } => {
                let i = state.devices.iter().position(|d| d.id == device).ok_or("not_found")?;
                match level.as_str() {
                    "known" => state.devices[i].trust = Trust::Known,
                    "mine" => state.devices[i].trust = Trust::Mine,
                    "blocked" => state.devices[i].trust = Trust::Blocked,
                    "forget" => {
                        state.devices.remove(i);
                        for peer in state.peers.values_mut().filter(|p| p.device.as_ref() == Some(&device)) {
                            peer.device = None;
                        }
                    }
                    _ => return Err("bad_command"),
                }
                // Taking trust away also stops what that device is sending right now.
                if matches!(level.as_str(), "blocked" | "forget") {
                    for t in state.transfers.iter().filter(|t| t.view.device == device && !over(&t.view.status)) {
                        t.ctl.cancel.store(true, SeqCst);
                    }
                }
                inner.save(&state);
            }
            Command::Address { address } => {
                let addr = parse_address(&address).ok_or("bad_address")?;
                let id = format!("manual:{addr}");
                state.peers.insert(id.clone(), Peer { name: addr.ip().to_string(), kind: "computer".into(), addr, receiving: true, device: None, seen: Instant::now(), manual: true });
                inner.touch(&mut state);
                return Ok(Some(id));
            }
            Command::ClearHistory => {
                state.history.clear();
                inner.save(&state);
            }
        }
        inner.touch(&mut state);
        Ok(None)
    }

    fn send(&self, peer_id: String, items: Vec<SendItem>, text: Option<String>) -> Result<String, &'static str> {
        if items.is_empty() == text.is_none() {
            return Err("nothing_to_send");
        }
        if text.as_ref().is_some_and(|t| t.len() > MAX_TEXT) {
            return Err("text_too_long");
        }
        let mut paths = std::collections::HashSet::new();
        let mut items = items;
        for item in &mut items {
            // Two photos picked from different albums can share a name.
            let original = item.path.clone();
            let mut n = 1;
            while !paths.insert(item.path.clone()) {
                item.path = crate::names::numbered(&original, n);
                n += 1;
            }
        }
        let total = items.iter().try_fold(0u64, |sum, i| sum.checked_add(i.size)).ok_or("too_big")?;
        let inner = &self.inner;
        let mut state = inner.state.lock().unwrap();
        let peer = state.peers.get(&peer_id).cloned().ok_or("peer_gone")?;
        let job = Job { key: hex(&random::<8>()), wire_id: hex(&random::<16>()), items, text, total };
        let view = View {
            id: job.key.clone(),
            out: true,
            peer: peer.name.clone(),
            device: peer.device.clone().unwrap_or_default(),
            kind: peer.kind.clone(),
            status: "connecting".into(),
            count: job.items.len(),
            total,
            files: file_views(&job.items),
            text: job.text.clone(),
            created: now_ms(),
            ..View::default()
        };
        let key = job.key.clone();
        let ctl = Arc::new(Ctl::default());
        state.transfers.push(Transfer { view, ctl: ctl.clone(), wire_id: job.wire_id.clone(), manifest: [0; 32], items: Arc::default(), accepted: true, lost_at: None });
        inner.touch(&mut state);
        let worker = inner.clone();
        spawn("hs-send", move || worker.run_send(ctl, job, peer_id, peer.device, peer.addr));
        Ok(key)
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.inner.stop.store(true, SeqCst);
        for t in &self.inner.state.lock().unwrap().transfers {
            t.ctl.cancel.store(true, SeqCst);
        }
        // Wakes the accept loop so that it can leave.
        let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, self.inner.port)), Duration::from_millis(200));
    }
}

/// Only addresses that can belong to a local network.
fn parse_address(text: &str) -> Option<SocketAddr> {
    let text = text.trim();
    let addr = match text.parse::<SocketAddr>() {
        Ok(addr) => addr,
        Err(_) => SocketAddr::new(text.parse::<IpAddr>().ok()?, PORT),
    };
    match addr.ip() {
        IpAddr::V4(ip) if ip.is_private() || ip.is_link_local() || ip.is_loopback() => Some(addr),
        _ => None,
    }
}
