//! The conversation between two devices: greeting, pairing, offer, consent, files, resume.

use crate::engine::{storage_id, Ctl, Inner, Item, Trust};
use crate::names::safe_relative_path;
use crate::util::{hex, random, sha256};
use crate::wire::{End, Frame, Kind, Link, CHUNK, R};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Write};
use std::sync::atomic::Ordering::SeqCst;
use std::time::{Duration, Instant};

const PROTOCOL: u32 = 1;
const TICK: Duration = Duration::from_millis(100);
const DECISION: Duration = Duration::from_secs(120);
const SILENCE: Duration = Duration::from_secs(20);
const MAX_FILES: usize = 100_000;
pub const MAX_TEXT: usize = 48 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Hello {
    pub v: u32,
    /// Random for each run. Only used to match a connection to a discovery entry.
    pub id: String,
    pub name: String,
    pub kind: String,
    /// "send" or "receive": what the *dialing* side wants to do.
    #[serde(default)]
    pub role: String,
    /// Whether the speaker already trusts the listener's key.
    pub known: bool,
}

#[derive(Serialize, Deserialize)]
struct Offer {
    id: String,
    count: usize,
    total: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Accept {
    next: usize,
    offset: u64,
    prefix: String,
}
#[derive(Serialize, Deserialize)]
struct Decline {
    reason: String,
}
#[derive(Serialize, Deserialize)]
struct FileHead {
    i: usize,
    offset: u64,
}
#[derive(Serialize, Deserialize)]
struct Done {
    next: usize,
}

fn my_hello(inner: &Inner, link: &Link, role: &str) -> Hello {
    let state = inner.state.lock().unwrap();
    let known = matches!(state.trust_of(&link.peer), Some(Trust::Known | Trust::Mine));
    Hello { v: PROTOCOL, id: inner.run_id.clone(), name: state.name.clone(), kind: inner.kind.clone(), role: role.into(), known }
}

fn read_hello(inner: &Inner, link: &mut Link) -> R<Hello> {
    let mut hello: Hello = expect(link, Kind::Hello, Duration::from_secs(8))?.json()?;
    if hello.v != PROTOCOL {
        return Err(End::Stop("update_needed"));
    }
    if inner.state.lock().unwrap().trust_of(&link.peer) == Some(Trust::Blocked) {
        return Err(End::Stop("blocked"));
    }
    hello.name = clean_name(&hello.name);
    Ok(hello)
}

pub fn greet_as_dialer(inner: &Inner, link: &mut Link, role: &str) -> R<Hello> {
    let mine = my_hello(inner, link, role);
    link.send_json(Kind::Hello, &mine)?;
    read_hello(inner, link)
}

pub fn read_greeting(inner: &Inner, link: &mut Link) -> R<Hello> {
    read_hello(inner, link)
}

pub fn answer_greeting(inner: &Inner, link: &mut Link) -> R<()> {
    let mine = my_hello(inner, link, "");
    link.send_json(Kind::Hello, &mine)
}

/// A name another device chose for itself: shown to people, so keep it short and honest.
pub fn clean_name(raw: &str) -> String {
    let name: String = raw
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{200B}' | '\u{FEFF}'))
        .take(40)
        .collect();
    let name = name.trim();
    if name.is_empty() { "HiSend".into() } else { name.into() }
}

fn expect(link: &mut Link, kind: Kind, wait: Duration) -> R<Frame> {
    let deadline = Instant::now() + wait;
    loop {
        match link.recv(deadline.saturating_duration_since(Instant::now()).max(Duration::from_millis(1)))? {
            Some(f) if f.kind == kind => return Ok(f),
            Some(f) if f.kind == Kind::Ping => {}
            Some(f) if f.kind == Kind::Decline => return Err(declined(&f)),
            Some(f) if f.kind == Kind::Cancel => return Err(End::Stop("cancelled_by_peer")),
            Some(_) => return Err(End::Stop("bad_message")),
            None if Instant::now() >= deadline => return Err(End::Lost("no answer".into())),
            None => {}
        }
    }
}

fn declined(frame: &Frame) -> End {
    let reason = frame.json::<Decline>().map(|d| d.reason).unwrap_or_default();
    End::Stop(match reason.as_str() {
        "space" => "peer_space",
        "off" => "peer_off",
        "busy" => "peer_busy",
        "too_many_tries" => "too_many_tries",
        "damaged" => "damaged",
        "write_failed" => "peer_write_failed",
        _ => "declined",
    })
}

/// Commit, then reveal. Both people see the same six digits only if both devices share this
/// exact connection. Because each side is bound before it learns the other's value, someone in
/// the middle gets one blind guess in a million instead of being able to search for a match.
fn pair(inner: &Inner, link: &mut Link) -> R<String> {
    inner.state.lock().unwrap().count_attempt()?;
    let mine = random::<32>();
    let (dialer_nonce, listener_nonce) = if link.dialer {
        link.send(Kind::Commit, &sha256(&[b"HS1-commit", &inner.identity.fingerprint, &mine]))?;
        let theirs = expect(link, Kind::Nonce, SILENCE)?.bytes32()?;
        link.send(Kind::Reveal, &mine)?;
        (mine, theirs)
    } else {
        let commitment = expect(link, Kind::Commit, SILENCE)?.bytes32()?;
        link.send(Kind::Nonce, &mine)?;
        let theirs = expect(link, Kind::Reveal, SILENCE)?.bytes32()?;
        if sha256(&[b"HS1-commit", &link.peer, &theirs]) != commitment {
            return Err(End::Stop("not_same_device"));
        }
        (theirs, mine)
    };
    let (dialer, listener) = if link.dialer { (inner.identity.fingerprint, link.peer) } else { (link.peer, inner.identity.fingerprint) };
    let digest = sha256(&[b"HS1-code", &dialer_nonce, &listener_nonce, &dialer, &listener, &link.binding()?]);
    let number = u64::from_be_bytes(digest[..8].try_into().unwrap()) % 1_000_000;
    Ok(format!("{number:06}"))
}

/// Waits for the person here to answer, while noticing if the other side leaves.
fn wait_answer(ctl: &Ctl, link: &mut Link) -> R<bool> {
    let deadline = Instant::now() + DECISION;
    loop {
        if ctl.cancel.load(SeqCst) {
            return Err(End::Stop("cancelled"));
        }
        match ctl.answer.swap(0, SeqCst) {
            1 => return Ok(true),
            2 => return Ok(false),
            _ => {}
        }
        if Instant::now() > deadline {
            return Err(End::Stop("no_answer"));
        }
        if let Some(f) = link.recv(TICK)? {
            match f.kind {
                Kind::Ping => {}
                Kind::Cancel => return Err(End::Stop("cancelled_by_peer")),
                Kind::Decline => return Err(declined(&f)),
                _ => return Err(End::Stop("bad_message")),
            }
        }
    }
}

// ---------------------------------------------------------------- sending

pub struct Job {
    pub key: String,
    pub wire_id: String,
    pub items: Vec<Item>,
    pub text: Option<String>,
    pub total: u64,
}

pub fn send_session(inner: &Inner, ctl: &Ctl, job: &Job, mut link: Link, hello: &Hello, accepted: &mut bool) -> R<()> {
    let result = send_inner(inner, ctl, job, &mut link, hello, accepted);
    if let Err(End::Stop(_)) = &result {
        let _ = link.send(Kind::Cancel, &[]);
    }
    link.close();
    result
}

fn send_inner(inner: &Inner, ctl: &Ctl, job: &Job, link: &mut Link, hello: &Hello, accepted: &mut bool) -> R<()> {
    let trusted = matches!(inner.state.lock().unwrap().trust_of(&link.peer), Some(Trust::Known | Trust::Mine));
    let new = !(trusted && hello.known);
    if new {
        if *accepted {
            // The device forgot us in the middle of a transfer. Never pair silently.
            return Err(End::Stop("not_same_device"));
        }
        let code = pair(inner, link)?;
        inner.update(&job.key, |v| {
            v.status = "compare".into();
            v.code = Some(code.clone());
        });
        if !wait_answer(ctl, link)? {
            return Err(End::Stop("code_mismatch"));
        }
        inner.state.lock().unwrap().attempt_succeeded();
        link.send(Kind::Confirm, &[])?;
    }
    link.send_json(Kind::Offer, &Offer { id: job.wire_id.clone(), count: job.items.len(), total: job.total, text: job.text.clone() })?;
    let mut page: Vec<(&str, u64, u64)> = Vec::new();
    let mut bytes = 0;
    for item in &job.items {
        let cost = item.path.len() * 2 + 48;
        if bytes + cost > 48 * 1024 && !page.is_empty() {
            link.send_json(Kind::Items, &page)?;
            page.clear();
            bytes = 0;
        }
        page.push((&item.path, item.size, item.modified_ms));
        bytes += cost;
    }
    if !page.is_empty() {
        link.send_json(Kind::Items, &page)?;
    }
    link.send(Kind::OfferEnd, &[])?;
    if !*accepted {
        inner.update(&job.key, |v| {
            v.status = "waiting".into();
            v.code = None;
        });
    }
    let accept: Accept = {
        let deadline = Instant::now() + if *accepted { Duration::from_secs(60) } else { DECISION + Duration::from_secs(10) };
        loop {
            if ctl.cancel.load(SeqCst) {
                return Err(End::Stop("cancelled"));
            }
            if Instant::now() > deadline {
                return Err(End::Stop("no_answer"));
            }
            match link.recv(TICK)? {
                Some(f) if f.kind == Kind::Accept => break f.json()?,
                Some(f) if f.kind == Kind::Ping => {}
                Some(f) if f.kind == Kind::Decline => return Err(declined(&f)),
                Some(f) if f.kind == Kind::Cancel => return Err(End::Stop("cancelled_by_peer")),
                Some(_) => return Err(End::Stop("bad_message")),
                None => {}
            }
        }
    };
    if accept.next > job.items.len() {
        return Err(End::Stop("bad_message"));
    }
    *accepted = true;
    inner.remember(&link.peer, &hello.name, &hello.kind, None);
    let mut done: u64 = job.items[..accept.next].iter().map(|i| i.size).sum();
    inner.update(&job.key, |v| {
        v.status = "active".into();
        v.done = done;
        v.done_files = accept.next;
    });

    let mut meter = Meter::new(done);
    let mut confirmed = accept.next;
    let mut buf = vec![0u8; CHUNK];
    for (i, item) in job.items.iter().enumerate().skip(accept.next) {
        let open = || inner.store.open_source(&item.source).map_err(|_| End::Stop("read_failed"));
        let mut file = open()?;
        let mut hasher = blake3::Hasher::new();
        let mut offset = 0;
        if i == accept.next && accept.offset > 0 && accept.offset <= item.size {
            // Resume only if both sides hold identical bytes up to that point.
            if hash_prefix(&mut file, &mut hasher, accept.offset, &mut buf, link)? && hex(hasher.finalize().as_bytes()) == accept.prefix {
                offset = accept.offset;
            } else {
                file = open()?;
                hasher = blake3::Hasher::new();
            }
        }
        link.send_json(Kind::File, &FileHead { i, offset })?;
        done += offset;
        inner.update_quiet(&job.key, |v| v.current = item.path.clone());
        while offset < item.size {
            let want = CHUNK.min((item.size - offset) as usize);
            let got = read_full(&mut file, &mut buf[..want]).map_err(|_| End::Stop("read_failed"))?;
            if got < want {
                return Err(End::Stop("source_changed"));
            }
            hasher.update(&buf[..want]);
            link.send(Kind::Data, &buf[..want])?;
            offset += want as u64;
            done += want as u64;
            sender_poll(inner, ctl, job, link, &mut confirmed)?;
            if let Some(rate) = meter.tick(done) {
                inner.update(&job.key, |v| {
                    v.done = done;
                    v.rate = rate;
                    v.done_files = i;
                });
            }
        }
        // A file that grew while we were reading it is not the file that was offered.
        if item.size > 0 && read_full(&mut file, &mut buf[..1]).unwrap_or(0) > 0 {
            return Err(End::Stop("source_changed"));
        }
        link.send(Kind::FileEnd, hasher.finalize().as_bytes())?;
        sender_poll(inner, ctl, job, link, &mut confirmed)?;
    }
    link.flush()?;
    inner.update(&job.key, |v| {
        v.status = "checking".into();
        v.done = done;
    });
    // Success is what the receiver confirms, not what we managed to push into the network.
    let mut last = Instant::now();
    let want = job.items.len().max(1);
    while confirmed < want {
        let before = confirmed;
        sender_poll(inner, ctl, job, link, &mut confirmed)?;
        if confirmed != before {
            last = Instant::now();
        } else if last.elapsed() > Duration::from_secs(90) {
            return Err(End::Lost("no confirmation".into()));
        } else {
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    Ok(())
}

fn sender_poll(inner: &Inner, ctl: &Ctl, job: &Job, link: &mut Link, confirmed: &mut usize) -> R<()> {
    let mut paused = false;
    let mut last_ping = Instant::now();
    loop {
        if ctl.cancel.load(SeqCst) {
            return Err(End::Stop("cancelled"));
        }
        while let Some(f) = link.recv(Duration::ZERO)? {
            match f.kind {
                Kind::Done => {
                    *confirmed = f.json::<Done>()?.next.max(*confirmed);
                    // The receiver hangs up right after its last confirmation. Looking any
                    // further would find a closed connection and call this success a failure.
                    if *confirmed >= job.items.len().max(1) {
                        return Ok(());
                    }
                }
                Kind::Ping => {}
                Kind::Cancel => return Err(End::Stop("cancelled_by_peer")),
                Kind::Decline => return Err(declined(&f)),
                _ => return Err(End::Stop("bad_message")),
            }
        }
        let want_pause = ctl.pause.load(SeqCst);
        if want_pause && !paused {
            link.send(Kind::Pause, &[])?;
            inner.update(&job.key, |v| {
                v.status = "paused".into();
                v.rate = 0;
            });
            paused = true;
        }
        if !want_pause {
            if paused {
                link.send(Kind::Resume, &[])?;
                inner.update(&job.key, |v| v.status = "active".into());
            }
            return Ok(());
        }
        if last_ping.elapsed() > Duration::from_secs(5) {
            link.send(Kind::Ping, &[])?;
            last_ping = Instant::now();
        }
        std::thread::sleep(TICK);
    }
}

fn read_full(file: &mut File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut at = 0;
    while at < buf.len() {
        match file.read(&mut buf[at..]) {
            Ok(0) => break,
            Ok(n) => at += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(at)
}

/// Returns false when the file is shorter than expected.
fn hash_prefix(file: &mut File, hasher: &mut blake3::Hasher, mut left: u64, buf: &mut [u8], link: &mut Link) -> R<bool> {
    let mut last_ping = Instant::now();
    while left > 0 {
        let want = (buf.len() as u64).min(left) as usize;
        let got = read_full(file, &mut buf[..want]).map_err(|_| End::Stop("read_failed"))?;
        hasher.update(&buf[..got]);
        if got < want {
            return Ok(false);
        }
        left -= got as u64;
        if last_ping.elapsed() > Duration::from_secs(3) {
            link.send(Kind::Ping, &[])?;
            last_ping = Instant::now();
        }
    }
    Ok(true)
}

/// Smooths speed and limits how often the UI is woken up.
struct Meter {
    at: Instant,
    bytes: u64,
    rate: f64,
}
impl Meter {
    fn new(bytes: u64) -> Self {
        Self { at: Instant::now(), bytes, rate: 0.0 }
    }
    fn tick(&mut self, bytes: u64) -> Option<u64> {
        let elapsed = self.at.elapsed().as_secs_f64();
        if elapsed < 0.25 {
            return None;
        }
        let now = bytes.saturating_sub(self.bytes) as f64 / elapsed;
        self.rate = if self.rate == 0.0 { now } else { self.rate * 0.75 + now * 0.25 };
        self.at = Instant::now();
        self.bytes = bytes;
        Some(self.rate as u64)
    }
}

// ---------------------------------------------------------------- receiving

pub fn receive_session(inner: &Inner, mut link: Link, hello: Hello) {
    let mut key = None;
    let result = receive_inner(inner, &mut link, &hello, &mut key);
    if let Err(End::Stop(code)) = &result {
        let _ = match *code {
            "cancelled_by_peer" => Ok(()),
            "cancelled" => link.send(Kind::Cancel, &[]),
            reason => link.send_json(Kind::Decline, &Decline { reason: reason.into() }),
        };
    }
    if let Some(key) = key {
        inner.finish_incoming(&key, result);
    }
    link.close();
}

fn receive_inner(inner: &Inner, link: &mut Link, hello: &Hello, key_out: &mut Option<String>) -> R<()> {
    let trust = {
        let state = inner.state.lock().unwrap();
        if !state.receiving {
            return Err(End::Stop("off"));
        }
        state.trust_of(&link.peer)
    };
    let new = !(matches!(trust, Some(Trust::Known | Trust::Mine)) && hello.known);
    let peer = link.peer;
    let fresh = |status: &str| inner.add_incoming(&peer, hello, status);
    let mut request: Option<(String, std::sync::Arc<Ctl>)> = None;
    if new {
        let (key, ctl) = fresh("pairing").ok_or(End::Stop("busy"))?;
        *key_out = Some(key.clone());
        let code = pair(inner, link)?;
        inner.update(&key, |v| {
            v.status = "compare".into();
            v.code = Some(code.clone());
        });
        // The sender's person confirms first. Only then are the file names sent to us.
        let deadline = Instant::now() + DECISION + Duration::from_secs(5);
        loop {
            if ctl.cancel.load(SeqCst) || ctl.answer.swap(0, SeqCst) == 2 {
                return Err(End::Stop("declined"));
            }
            if Instant::now() > deadline {
                return Err(End::Stop("no_answer"));
            }
            match link.recv(TICK)? {
                Some(f) if f.kind == Kind::Confirm => break,
                Some(f) if f.kind == Kind::Ping => {}
                Some(f) if f.kind == Kind::Cancel => return Err(End::Stop("cancelled_by_peer")),
                Some(_) => return Err(End::Stop("bad_message")),
                None => {}
            }
        }
        request = Some((key, ctl));
    }

    let offer: Offer = expect(link, Kind::Offer, SILENCE)?.json()?;
    if offer.count > MAX_FILES || offer.id.len() > 64 || offer.text.as_ref().is_some_and(|t| t.len() > MAX_TEXT) || (offer.count == 0) != offer.text.is_some() {
        return Err(End::Stop("bad_message"));
    }
    let mut items: Vec<Item> = Vec::new();
    let mut manifest = blake3::Hasher::new();
    loop {
        let Some(f) = link.recv(SILENCE)? else { return Err(End::Lost("offer incomplete".into())) };
        match f.kind {
            Kind::OfferEnd => break,
            Kind::Ping => {}
            Kind::Items => {
                manifest.update(&f.body);
                for (raw, size, modified_ms) in f.json::<Vec<(String, u64, u64)>>()? {
                    let path = safe_relative_path(&raw, inner.target).ok_or(End::Stop("bad_name"))?;
                    items.push(Item { path, size, modified_ms, source: raw });
                }
                if items.len() > offer.count {
                    return Err(End::Stop("bad_message"));
                }
            }
            Kind::Cancel => return Err(End::Stop("cancelled_by_peer")),
            _ => return Err(End::Stop("bad_message")),
        }
    }
    let total = items.iter().try_fold(0u64, |sum, i| sum.checked_add(i.size));
    if items.len() != offer.count || total != Some(offer.total) {
        return Err(End::Stop("bad_message"));
    }
    let manifest = *manifest.finalize().as_bytes();
    // The peer chose this id, so it is hashed before it becomes a folder name on our disk.
    let folder = storage_id(&hex(&peer), &offer.id);

    // The same device continuing the same accepted transfer.
    if let Some((key, ctl, items)) = inner.find_resumable(&link.peer, &offer.id, &manifest) {
        *key_out = Some(key.clone());
        return receive_files(inner, link, &key, &ctl, &items, &folder);
    }

    // Already refused or cancelled here. The sender may have missed that; never ask twice.
    if inner.was_ended(&link.peer, &offer.id) {
        return Err(End::Stop("cancelled"));
    }

    let (key, ctl) = match request {
        Some(r) => r,
        None => fresh("request").ok_or(End::Stop("busy"))?,
    };
    *key_out = Some(key.clone());
    inner.describe_incoming(&key, &offer.id, manifest, &items, offer.total, offer.text.clone());
    let free = inner.store.free_space();
    if free.is_some_and(|free| free < offer.total.saturating_add(64 << 20)) {
        return Err(End::Stop("space"));
    }
    // "My device" skips the question, unless it would nearly fill the disk.
    let roomy = free.is_none_or(|free| free - offer.total > 2 << 30);
    if new || trust != Some(Trust::Mine) || !roomy {
        inner.update(&key, |v| v.status = "request".into());
        if !wait_answer(&ctl, link)? {
            return Err(End::Stop("declined"));
        }
    }
    if new {
        inner.state.lock().unwrap().attempt_succeeded();
    }
    inner.remember(&link.peer, &hello.name, &hello.kind, None);
    inner.mark_accepted(&key);
    let items = inner.items_of(&key);
    receive_files(inner, link, &key, &ctl, &items, &folder)
}

fn receive_files(inner: &Inner, link: &mut Link, key: &str, ctl: &Ctl, items: &[Item], folder: &str) -> R<()> {
    let _live = ctl.enter();
    let epoch = ctl.epoch.fetch_add(1, SeqCst) + 1;
    // If an older, half-dead connection still serves this transfer it sees the new epoch and leaves.
    let mut progress = ctl.progress.lock().unwrap();
    let store = &inner.store;
    let write_failed = |_| End::Stop("write_failed");

    let mut file: Option<File> = None;
    let mut hasher = blake3::Hasher::new();
    if progress.offset > 0 {
        let item = &items[progress.next];
        let mut partial = store.open(folder, progress.next, &item.path, item.size, true).map_err(write_failed)?;
        let mut buf = vec![0u8; CHUNK];
        if hash_prefix(&mut partial, &mut hasher, progress.offset, &mut buf, link)? {
            file = Some(partial);
        } else {
            progress.offset = 0;
            hasher = blake3::Hasher::new();
        }
    }
    link.send_json(Kind::Accept, &Accept { next: progress.next, offset: progress.offset, prefix: hex(hasher.finalize().as_bytes()) })?;
    if items.is_empty() {
        return link.send_json(Kind::Done, &Done { next: 1 });
    }

    if progress.next == items.len() {
        // Everything had arrived, only our last confirmation was lost.
        return Ok(());
    }
    let before: u64 = items[..progress.next].iter().map(|i| i.size).sum();
    let mut done = before + progress.offset;
    inner.update(key, |v| {
        v.status = "active".into();
        v.code = None;
        v.done = done;
        v.done_files = progress.next;
    });
    let mut meter = Meter::new(done);
    let mut last_frame = Instant::now();
    let mut last_ack = Instant::now();
    let mut in_file = false;
    while progress.next < items.len() {
        if ctl.cancel.load(SeqCst) {
            return Err(End::Stop("cancelled"));
        }
        if ctl.epoch.load(SeqCst) != epoch {
            return Err(End::Lost("replaced".into()));
        }
        let Some(frame) = link.recv(TICK * 3)? else {
            if last_frame.elapsed() > SILENCE {
                return Err(End::Lost("silent".into()));
            }
            continue;
        };
        last_frame = Instant::now();
        let i = progress.next;
        let item = &items[i];
        match frame.kind {
            Kind::File => {
                let head: FileHead = frame.json()?;
                if in_file || head.i != i || (head.offset != progress.offset && head.offset != 0) {
                    return Err(End::Stop("bad_message"));
                }
                if head.offset == 0 {
                    done -= progress.offset;
                    progress.offset = 0;
                    hasher = blake3::Hasher::new();
                    file = Some(store.open(folder, i, &item.path, item.size, false).map_err(write_failed)?);
                }
                in_file = true;
                inner.update_quiet(key, |v| v.current = item.path.clone());
            }
            Kind::Data => {
                let out = file.as_mut().filter(|_| in_file).ok_or(End::Stop("bad_message"))?;
                let len = frame.body.len() as u64;
                if progress.offset + len > item.size {
                    return Err(End::Stop("bad_message"));
                }
                out.write_all(&frame.body).map_err(write_failed)?;
                hasher.update(&frame.body);
                progress.offset += len;
                done += len;
                if let Some(rate) = meter.tick(done) {
                    let files = progress.next;
                    inner.update(key, |v| {
                        v.done = done;
                        v.rate = rate;
                        v.done_files = files;
                    });
                }
            }
            Kind::FileEnd => {
                if !in_file || progress.offset != item.size || frame.bytes32()? != *hasher.finalize().as_bytes() {
                    return Err(End::Stop("damaged"));
                }
                drop(file.take());
                let saved = store.finish(folder, i, &item.path, item.modified_ms).map_err(write_failed)?;
                inner.file_saved(key, i, saved);
                in_file = false;
                hasher = blake3::Hasher::new();
                progress.next += 1;
                progress.offset = 0;
                if last_ack.elapsed() > Duration::from_millis(200) || progress.next == items.len() {
                    link.send_json(Kind::Done, &Done { next: progress.next })?;
                    last_ack = Instant::now();
                }
            }
            Kind::Pause => inner.update(key, |v| {
                v.status = "paused".into();
                v.rate = 0;
            }),
            Kind::Resume => inner.update(key, |v| v.status = "active".into()),
            Kind::Ping => {}
            Kind::Cancel => return Err(End::Stop("cancelled_by_peer")),
            _ => return Err(End::Stop("bad_message")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::identity::Identity;
    use crate::wire::Link;
    use crate::{Config, Engine, FolderStore};
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    fn engine(dir: &std::path::Path, name: &str) -> Engine {
        let home = dir.join(name);
        std::fs::create_dir_all(&home).unwrap();
        let store = Arc::new(FolderStore::new(home.join("inbox")));
        Engine::start(Config { data_dir: home, name: name.into(), kind: "phone".into(), port: 0, discovery: false, store }).unwrap()
    }

    /// Someone in the middle ends both encrypted connections and passes every message along.
    #[test]
    fn terminating_relay_is_detected() {
        let dir = std::env::temp_dir().join(format!("hisend-mitm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (a, b) = (engine(&dir, "a"), engine(&dir, "b"));
        b.command(r#"{"cmd":"receiving","on":true}"#);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let target = b.port();
        let evil_dir = dir.join("evil");
        std::fs::create_dir_all(&evil_dir).unwrap();
        std::thread::spawn(move || {
            let me = Identity::load_or_create(&evil_dir).unwrap();
            let mut left = Link::accept(listener.accept().unwrap().0, &me).unwrap();
            let mut right = Link::dial(TcpStream::connect(("127.0.0.1", target)).unwrap(), &me).unwrap();
            loop {
                for turn in 0..2 {
                    let (from, to) = if turn == 0 { (&mut left, &mut right) } else { (&mut right, &mut left) };
                    match from.recv(Duration::from_millis(5)) {
                        Ok(Some(f)) => {
                            if to.send(f.kind, &f.body).is_err() {
                                return;
                            }
                        }
                        Ok(None) => {}
                        Err(_) => return,
                    }
                }
            }
        });
        let added: serde_json::Value = serde_json::from_str(&a.command(&format!(r#"{{"cmd":"address","address":"127.0.0.1:{port}"}}"#))).unwrap();
        a.command(&format!(r#"{{"cmd":"send","peer":{},"text":"hi"}}"#, added["id"]));
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let state: serde_json::Value = serde_json::from_str(&b.wait(0, Duration::ZERO)).unwrap();
            let t = &state["transfers"][0];
            assert!(t["code"].is_null(), "the receiver showed a code through a relay");
            if t["status"] == "failed" {
                assert_eq!(t["error"], "not_same_device");
                break;
            }
            assert!(Instant::now() < deadline, "{t}");
            std::thread::sleep(Duration::from_millis(10));
        }
        drop((a, b));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
