//! Real engines talking over real sockets on this machine.

use hisend_core::{Config, Engine, FolderStore};
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::Arc;
use std::time::{Duration, Instant};

struct Device {
    engine: Engine,
    home: PathBuf,
}

static NEXT: AtomicUsize = AtomicUsize::new(0);

impl Device {
    fn new(name: &str) -> Self {
        let home = std::env::temp_dir().join(format!("hisend-test-{}-{}", std::process::id(), NEXT.fetch_add(1, SeqCst)));
        Self::at(name, home)
    }
    fn at(name: &str, home: PathBuf) -> Self {
        fs::create_dir_all(home.join("inbox")).unwrap();
        let store = Arc::new(FolderStore::new(home.join("inbox")));
        let engine = Engine::start(Config { data_dir: home.join("data"), name: name.into(), kind: "computer".into(), port: 0, discovery: false, store }).unwrap();
        Self { engine, home }
    }
    fn receiving(name: &str) -> Self {
        let d = Self::new(name);
        d.run(json!({"cmd":"receiving","on":true}));
        d
    }
    fn run(&self, command: Value) -> Value {
        serde_json::from_str(&self.engine.command(&command.to_string())).unwrap()
    }
    fn state(&self) -> Value {
        serde_json::from_str(&self.engine.wait(0, Duration::ZERO)).unwrap()
    }
    /// Waits until the newest transfer satisfies `test`.
    fn until(&self, what: &str, test: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + Duration::from_secs(40);
        loop {
            let t = self.state()["transfers"][0].clone();
            if test(&t) {
                return t;
            }
            assert!(Instant::now() < deadline, "waiting for {what}, have {t}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    fn status(&self, status: &str) -> Value {
        self.until(status, |t| t["status"] == status)
    }
    fn answer(&self, t: &Value, yes: bool) {
        assert_eq!(self.run(json!({"cmd":"answer","id":t["id"],"yes":yes}))["ok"], true);
    }
    fn file(&self, name: &str, bytes: &[u8]) -> Value {
        let path = self.home.join("out").join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        json!({"path": name, "size": bytes.len(), "modified_ms": 1_700_000_000_000u64, "source": path})
    }
    fn send_via(&self, port: u16, items: Vec<Value>) -> Value {
        let peer = self.run(json!({"cmd":"address","address":format!("127.0.0.1:{port}")}))["id"].clone();
        let r = self.run(json!({"cmd":"send","peer":peer,"items":items}));
        assert_eq!(r["ok"], true, "{r}");
        r
    }
    fn inbox(&self, name: &str) -> PathBuf {
        self.home.join("inbox").join(name)
    }
    fn inbox_is_empty(&self) -> bool {
        fs::read_dir(self.home.join("inbox")).unwrap().next().is_none()
    }
}
impl Drop for Device {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.home);
    }
}

fn noise(len: usize, seed: u64) -> Vec<u8> {
    let mut x = seed | 1;
    let mut out = Vec::with_capacity(len + 8);
    while out.len() < len {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        out.extend_from_slice(&x.to_le_bytes());
    }
    out.truncate(len);
    out
}

/// First contact: both people compare the code, then the receiver accepts.
fn pair(from: &Device, to: &Device) {
    let a = from.status("compare");
    let b = to.status("compare");
    assert_eq!(a["code"], b["code"]);
    assert_eq!(a["code"].as_str().unwrap().len(), 6);
    assert_eq!(b["count"], 0, "file names must not arrive before the sender confirmed");
    from.answer(&a, true);
    let request = to.status("request");
    assert!(to.inbox_is_empty(), "nothing may be stored before consent");
    to.answer(&request, true);
}

#[test]
fn first_contact_then_exact_bytes() {
    let (phone, pc) = (Device::new("هاتف"), Device::receiving("PC"));
    let photo = noise(3 * 1024 * 1024 + 123, 7);
    fs::write(pc.inbox("صورة العيد.heic"), b"older file").unwrap();
    let items = vec![phone.file("صورة العيد.heic", &photo), phone.file("empty.txt", b""), phone.file("رحلة/يوم 1/a.bin", &photo[..256 * 1024])];
    // Remove the pre-existing file from the "nothing stored" check by moving it back later.
    let old = fs::read(pc.inbox("صورة العيد.heic")).unwrap();
    fs::remove_file(pc.inbox("صورة العيد.heic")).unwrap();
    phone.send_via(pc.engine.port(), items);
    let a = phone.status("compare");
    pc.status("compare");
    phone.answer(&a, true);
    let request = pc.status("request");
    assert_eq!(request["count"], 3);
    assert_eq!(request["peer"], "هاتف");
    assert!(pc.inbox_is_empty());
    fs::write(pc.inbox("صورة العيد.heic"), &old).unwrap();
    pc.answer(&request, true);
    phone.status("done");
    let done = pc.status("done");
    assert_eq!(fs::read(pc.inbox("صورة العيد.heic")).unwrap(), old, "an existing file was replaced");
    assert_eq!(fs::read(pc.inbox("صورة العيد (1).heic")).unwrap(), photo);
    assert_eq!(done["files"][0]["saved"], "صورة العيد (1).heic");
    assert_eq!(fs::read(pc.inbox("empty.txt")).unwrap(), b"");
    assert_eq!(fs::read(pc.inbox("رحلة/يوم 1/a.bin")).unwrap(), &photo[..256 * 1024]);
    let modified = fs::metadata(pc.inbox("empty.txt")).unwrap().modified().unwrap();
    assert_eq!(modified.duration_since(std::time::UNIX_EPOCH).unwrap().as_millis(), 1_700_000_000_000);
    assert!(!pc.inbox(".hisend-partial").exists());
}

#[test]
fn trust_levels() {
    let (phone, pc) = (Device::new("phone"), Device::receiving("PC"));
    phone.send_via(pc.engine.port(), vec![phone.file("1.bin", b"one")]);
    pair(&phone, &pc);
    phone.status("done");
    pc.status("done");

    // Known: no code any more, but still a question.
    phone.send_via(pc.engine.port(), vec![phone.file("2.bin", b"two")]);
    let request = pc.status("request");
    assert!(request["code"].is_null());
    pc.answer(&request, false);
    phone.status("declined");
    assert!(!pc.inbox("2.bin").exists());

    // Mine: arrives without a question.
    let device = pc.state()["devices"][0]["id"].clone();
    pc.run(json!({"cmd":"trust","device":device,"level":"mine"}));
    phone.send_via(pc.engine.port(), vec![phone.file("3.bin", b"three")]);
    phone.status("done");
    pc.status("done");
    assert_eq!(fs::read(pc.inbox("3.bin")).unwrap(), b"three");

    // Forgotten: back to a stranger with a code.
    pc.run(json!({"cmd":"trust","device":device,"level":"forget"}));
    phone.send_via(pc.engine.port(), vec![phone.file("4.bin", b"four")]);
    let t = phone.status("compare");
    phone.answer(&t, false);
    assert_eq!(phone.status("failed")["error"], "code_mismatch");
    assert!(!pc.inbox("4.bin").exists());
}

#[test]
fn same_name_with_another_key_is_a_stranger() {
    let (phone, pc) = (Device::new("My phone"), Device::receiving("PC"));
    phone.send_via(pc.engine.port(), vec![phone.file("1", b"1")]);
    pair(&phone, &pc);
    pc.status("done");
    let device = pc.state()["devices"][0]["id"].clone();
    pc.run(json!({"cmd":"trust","device":device,"level":"mine"}));
    let impostor = Device::new("My phone");
    impostor.send_via(pc.engine.port(), vec![impostor.file("evil", b"x")]);
    let t = pc.status("compare");
    assert!(t["code"].is_string());
    assert!(!pc.inbox("evil").exists());
}

#[test]
fn not_receiving_means_nothing_gets_in() {
    let (phone, pc) = (Device::new("phone"), Device::new("PC"));
    phone.send_via(pc.engine.port(), vec![phone.file("1", b"1")]);
    assert_eq!(phone.status("failed")["error"], "peer_off");
    assert_eq!(pc.state()["transfers"].as_array().unwrap().len(), 0);
}

#[test]
fn code_guessing_is_limited() {
    let pc = Device::receiving("PC");
    for n in 0..4 {
        // A new key each time, so the limit cannot be escaped by changing identity.
        let stranger = Device::new("x");
        stranger.send_via(pc.engine.port(), vec![stranger.file("1", b"1")]);
        if n < 3 {
            let t = stranger.status("compare");
            stranger.answer(&t, false);
            stranger.status("failed");
            pc.until("closed", |t| t["status"] == "cancelled" || t["status"] == "failed" || t["status"] == "declined");
        } else {
            assert_eq!(stranger.status("failed")["error"], "too_many_tries");
        }
    }
}

#[test]
fn text_and_cancel_and_pause() {
    let (phone, pc) = (Device::new("phone"), Device::receiving("PC"));
    let peer = phone.run(json!({"cmd":"address","address":format!("127.0.0.1:{}", pc.engine.port())}))["id"].clone();
    phone.run(json!({"cmd":"send","peer":peer,"text":"مرحبا https://example.com"}));
    pair(&phone, &pc);
    phone.status("done");
    assert_eq!(pc.status("done")["text"], "مرحبا https://example.com");
    let saved = fs::read_to_string(pc.home.join("data/state.json")).unwrap();
    assert!(!saved.contains("example.com"), "shared text must not be written to disk");

    // Pause holds the bytes, resume finishes them.
    let proxy = Proxy::start(pc.engine.port(), Some(20_000_000), None);
    let data = noise(24 * 1024 * 1024, 3);
    phone.send_via(proxy.port, vec![phone.file("big.bin", &data)]);
    let request = pc.status("request");
    pc.answer(&request, true);
    let t = phone.until("progress", |t| t["done"].as_u64().unwrap_or(0) > 2_000_000);
    phone.run(json!({"cmd":"pause","id":t["id"],"on":true}));
    phone.status("paused");
    pc.status("paused");
    phone.run(json!({"cmd":"pause","id":t["id"],"on":false}));
    pc.status("done");
    assert!(fs::read(pc.inbox("big.bin")).unwrap() == data);

    // Cancel leaves nothing behind.
    phone.send_via(proxy.port, vec![phone.file("gone.bin", &data)]);
    let request = pc.status("request");
    pc.answer(&request, true);
    let t = pc.until("progress", |t| t["done"].as_u64().unwrap_or(0) > 2_000_000);
    pc.run(json!({"cmd":"cancel","id":t["id"]}));
    pc.status("cancelled");
    phone.status("cancelled");
    assert!(!pc.inbox("gone.bin").exists() && !pc.inbox(".hisend-partial").exists());
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(pc.state()["transfers"][0]["id"], t["id"], "a cancelled transfer asked again");
}

#[test]
fn survives_a_cut_connection_without_starting_over() {
    let (phone, pc) = (Device::new("phone"), Device::receiving("PC"));
    let proxy = Proxy::start(pc.engine.port(), Some(60_000_000), Some(vec![9_000_000, 11_000_000]));
    let (small, data) = (noise(700_000, 5), noise(30 * 1024 * 1024, 11));
    phone.send_via(proxy.port, vec![phone.file("small.bin", &small), phone.file("video.mp4", &data)]);
    pair(&phone, &pc);
    phone.status("done");
    pc.status("done");
    assert!(fs::read(pc.inbox("video.mp4")).unwrap() == data, "content differs after resuming");
    assert!(fs::read(pc.inbox("small.bin")).unwrap() == small);
    assert!(!pc.inbox("video (1).mp4").exists());
    assert!(proxy.connections.load(SeqCst) >= 3, "the connection was never cut");
    let sent = proxy.bytes.load(SeqCst);
    let total = (small.len() + data.len()) as u64;
    assert!(sent < total + 16 * 1024 * 1024, "sent {sent} for {total}: it started over");
}

#[test]
fn relay_in_the_middle_never_gets_a_matching_code() {
    // The plain relay cannot read anything, so the devices still pair with each other. A relay
    // that terminates TLS is covered by the unit test next to the pairing code.
    let (phone, pc) = (Device::new("phone"), Device::receiving("PC"));
    let proxy = Proxy::start(pc.engine.port(), None, None);
    phone.send_via(proxy.port, vec![phone.file("secret-name.txt", b"secret content 12345")]);
    pair(&phone, &pc);
    phone.status("done");
    let seen = proxy.seen.lock().unwrap();
    for needle in [&b"secret-name"[..], b"secret content", b"phone"] {
        assert!(!seen.windows(needle.len()).any(|w| w == needle), "readable data on the wire");
    }
}

#[test]
fn identity_and_trust_survive_a_restart() {
    let (phone, pc) = (Device::new("phone"), Device::receiving("PC"));
    phone.send_via(pc.engine.port(), vec![phone.file("1", b"1")]);
    pair(&phone, &pc);
    phone.status("done");
    pc.status("done");
    let home = std::env::temp_dir().join(format!("hisend-moved-{}", std::process::id()));
    let _ = fs::remove_dir_all(&home);
    fs::rename(&phone.home, &home).unwrap();
    let again = Device::at("ignored", home);
    assert_eq!(again.state()["me"]["name"], "phone");
    again.send_via(pc.engine.port(), vec![again.file("2", b"2")]);
    assert!(pc.status("request")["code"].is_null());
}

#[test]
fn many_small_files() {
    let (phone, pc) = (Device::new("phone"), Device::receiving("PC"));
    let items: Vec<_> = (0..1500).map(|i| phone.file(&format!("many/{i}.txt"), format!("file {i}").as_bytes())).collect();
    phone.send_via(pc.engine.port(), items);
    pair(&phone, &pc);
    phone.status("done");
    let done = pc.status("done");
    assert_eq!(done["done_files"], 1500);
    for i in [0, 749, 1499] {
        assert_eq!(fs::read_to_string(pc.inbox(&format!("many/{i}.txt"))).unwrap(), format!("file {i}"));
    }
}

/// A network with a speed limit that can break.
struct Proxy {
    port: u16,
    bytes: Arc<AtomicU64>,
    connections: Arc<AtomicUsize>,
    seen: Arc<std::sync::Mutex<Vec<u8>>>,
}
impl Proxy {
    fn start(target: u16, rate: Option<u64>, cuts: Option<Vec<u64>>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy = Self { port: listener.local_addr().unwrap().port(), bytes: Arc::default(), connections: Arc::default(), seen: Arc::default() };
        let (bytes, connections, seen) = (proxy.bytes.clone(), proxy.connections.clone(), proxy.seen.clone());
        std::thread::spawn(move || {
            for client in listener.incoming().flatten() {
                let n = connections.fetch_add(1, SeqCst);
                let limit = cuts.as_ref().and_then(|c| c.get(n).copied());
                let Ok(server) = TcpStream::connect(("127.0.0.1", target)) else { continue };
                let (mut c2, mut s2) = (client.try_clone().unwrap(), server.try_clone().unwrap());
                std::thread::spawn(move || {
                    let _ = std::io::copy(&mut s2, &mut c2);
                    let _ = c2.shutdown(Shutdown::Both);
                });
                let (bytes, seen) = (bytes.clone(), seen.clone());
                std::thread::spawn(move || {
                    let (mut client, mut server) = (client, server);
                    let mut buf = vec![0u8; 64 * 1024];
                    let mut passed = 0u64;
                    while let Ok(len) = client.read(&mut buf) {
                        if len == 0 || limit.is_some_and(|l| passed > l) || server.write_all(&buf[..len]).is_err() {
                            break;
                        }
                        passed += len as u64;
                        bytes.fetch_add(len as u64, SeqCst);
                        let mut seen = seen.lock().unwrap();
                        if seen.len() < 200_000 {
                            seen.extend_from_slice(&buf[..len]);
                        }
                        drop(seen);
                        if let Some(rate) = rate {
                            std::thread::sleep(Duration::from_secs_f64(len as f64 / rate as f64));
                        }
                    }
                    let _ = client.shutdown(Shutdown::Both);
                    let _ = server.shutdown(Shutdown::Both);
                });
            }
        });
        proxy
    }
}
