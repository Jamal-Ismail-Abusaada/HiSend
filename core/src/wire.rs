//! One encrypted connection carrying small typed frames: kind (1 byte), length (u32 LE), payload.

use crate::identity::Identity;
use crate::util::sha256;
use rustls::pki_types::ServerName;
use rustls::{ClientConnection, Connection, ServerConnection};
use serde::{de::DeserializeOwned, Serialize};
use std::io::{self, ErrorKind, Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

pub const CHUNK: usize = 256 * 1024;
const MAX_CONTROL: usize = 64 * 1024;
const HANDSHAKE: Duration = Duration::from_secs(8);
const WRITE_STALL: Duration = Duration::from_secs(20);

/// Why a session ended.
#[derive(Debug)]
pub enum End {
    /// The network failed. Worth trying again.
    Lost(String),
    /// A final outcome, as a stable code the UI translates.
    Stop(&'static str),
}
pub type R<T> = Result<T, End>;

impl From<io::Error> for End {
    fn from(e: io::Error) -> Self {
        End::Lost(e.to_string())
    }
}
impl From<rustls::Error> for End {
    fn from(e: rustls::Error) -> Self {
        End::Lost(e.to_string())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Kind {
    Hello = 1,
    Commit,
    Nonce,
    Reveal,
    Confirm,
    Offer,
    Items,
    OfferEnd,
    Accept,
    Decline,
    File,
    Data,
    FileEnd,
    Done,
    Ping,
    Cancel,
    Pause,
    Resume,
}

impl Kind {
    fn from(byte: u8) -> Option<Self> {
        use Kind::*;
        [Hello, Commit, Nonce, Reveal, Confirm, Offer, Items, OfferEnd, Accept, Decline, File, Data, FileEnd, Done, Ping, Cancel, Pause, Resume]
            .into_iter()
            .find(|k| *k as u8 == byte)
    }
}

pub struct Frame {
    pub kind: Kind,
    pub body: Vec<u8>,
}

impl Frame {
    pub fn json<T: DeserializeOwned>(&self) -> R<T> {
        serde_json::from_slice(&self.body).map_err(|_| End::Stop("bad_message"))
    }
    pub fn bytes32(&self) -> R<[u8; 32]> {
        self.body.as_slice().try_into().map_err(|_| End::Stop("bad_message"))
    }
}

pub struct Link {
    tls: Connection,
    sock: TcpStream,
    buf: Vec<u8>,
    start: usize,
    pub peer: [u8; 32],
    pub dialer: bool,
}

impl Link {
    pub fn dial(sock: TcpStream, me: &Identity) -> R<Self> {
        // The name is never used for trust, TLS merely requires one.
        let name = ServerName::try_from("hisend").map_err(|_| End::Stop("internal"))?;
        let tls = ClientConnection::new(me.client.clone(), name)?;
        Self::handshake(tls.into(), sock, true)
    }

    pub fn accept(sock: TcpStream, me: &Identity) -> R<Self> {
        let tls = ServerConnection::new(me.server.clone())?;
        Self::handshake(tls.into(), sock, false)
    }

    fn handshake(mut tls: Connection, mut sock: TcpStream, dialer: bool) -> R<Self> {
        sock.set_nonblocking(false)?;
        sock.set_nodelay(true)?;
        sock.set_write_timeout(Some(HANDSHAKE))?;
        let deadline = Instant::now() + HANDSHAKE;
        while tls.is_handshaking() || tls.wants_write() {
            if tls.wants_write() {
                tls.write_tls(&mut sock)?;
                continue;
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(End::Lost("handshake timed out".into()));
            }
            sock.set_read_timeout(Some(left))?;
            if tls.read_tls(&mut sock)? == 0 {
                return Err(End::Lost("closed during handshake".into()));
            }
            if let Err(e) = tls.process_new_packets() {
                let _ = tls.write_tls(&mut sock);
                return Err(e.into());
            }
        }
        let cert = tls.peer_certificates().and_then(|c| c.first()).ok_or(End::Stop("no_identity"))?;
        let peer = sha256(&[cert.as_ref()]);
        sock.set_write_timeout(Some(WRITE_STALL))?;
        let mut link = Self { tls, sock, buf: Vec::new(), start: 0, peer, dialer };
        // The peer's first frames may have arrived together with the end of the handshake.
        link.take_plaintext()?;
        Ok(link)
    }

    /// Secret bound to this very connection. A relay in the middle has two different values.
    pub fn binding(&mut self) -> R<[u8; 32]> {
        Ok(self.tls.export_keying_material([0u8; 32], b"EXPORTER-HiSend-pairing-v1", None)?)
    }

    pub fn send(&mut self, kind: Kind, body: &[u8]) -> R<()> {
        debug_assert!(body.len() <= if kind == Kind::Data { CHUNK } else { MAX_CONTROL });
        let mut head = [kind as u8, 0, 0, 0, 0];
        head[1..].copy_from_slice(&(body.len() as u32).to_le_bytes());
        self.push(&head)?;
        self.push(body)?;
        // File content is batched: thousands of tiny files should not cost a packet each.
        if matches!(kind, Kind::File | Kind::Data | Kind::FileEnd) {
            return Ok(());
        }
        self.flush()
    }

    pub fn send_json<T: Serialize>(&mut self, kind: Kind, body: &T) -> R<()> {
        let body = serde_json::to_vec(body).map_err(|_| End::Stop("internal"))?;
        self.send(kind, &body)
    }

    fn push(&mut self, mut data: &[u8]) -> R<()> {
        while !data.is_empty() {
            let n = self.tls.writer().write(data)?;
            data = &data[n..];
            if !data.is_empty() {
                // TLS buffer is full: move it to the socket. This is the back-pressure.
                self.flush()?;
            }
        }
        Ok(())
    }

    pub fn flush(&mut self) -> R<()> {
        while self.tls.wants_write() {
            self.tls.write_tls(&mut self.sock)?;
        }
        Ok(())
    }

    /// Next frame, or `None` when nothing complete arrived within `wait`. Zero means "just look".
    pub fn recv(&mut self, wait: Duration) -> R<Option<Frame>> {
        let deadline = Instant::now() + wait;
        loop {
            if let Some(frame) = self.parse()? {
                return Ok(Some(frame));
            }
            let left = deadline.saturating_duration_since(Instant::now());
            let result = if wait.is_zero() {
                self.sock.set_nonblocking(true)?;
                let result = self.tls.read_tls(&mut self.sock);
                self.sock.set_nonblocking(false)?;
                result
            } else if left.is_zero() {
                return Ok(None);
            } else {
                self.sock.set_read_timeout(Some(left.max(Duration::from_millis(1))))?;
                self.tls.read_tls(&mut self.sock)
            };
            match result {
                Ok(0) => return Err(End::Lost("closed".into())),
                Ok(_) => self.take_plaintext()?,
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => return Ok(None),
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) => return Err(e.into()),
            }
        }
    }

    fn take_plaintext(&mut self) -> R<()> {
        let mut pending = self.tls.process_new_packets()?.plaintext_bytes_to_read();
        if self.start > 0 && self.start >= self.buf.len() / 2 {
            self.buf.drain(..self.start);
            self.start = 0;
        }
        while pending > 0 {
            let at = self.buf.len();
            self.buf.resize(at + pending, 0);
            let n = self.tls.reader().read(&mut self.buf[at..])?;
            self.buf.truncate(at + n);
            if n == 0 {
                break;
            }
            pending -= n;
        }
        Ok(())
    }

    fn parse(&mut self) -> R<Option<Frame>> {
        let data = &self.buf[self.start..];
        if data.len() < 5 {
            return Ok(None);
        }
        let kind = Kind::from(data[0]).ok_or(End::Stop("bad_message"))?;
        let len = u32::from_le_bytes(data[1..5].try_into().unwrap()) as usize;
        // Checked before anything is stored, so a peer cannot make us allocate freely.
        if len > if kind == Kind::Data { CHUNK } else { MAX_CONTROL } {
            return Err(End::Stop("bad_message"));
        }
        if data.len() < 5 + len {
            return Ok(None);
        }
        let body = data[5..5 + len].to_vec();
        self.start += 5 + len;
        Ok(Some(Frame { kind, body }))
    }

    pub fn close(mut self) {
        self.tls.send_close_notify();
        let _ = self.flush();
        let _ = self.sock.shutdown(std::net::Shutdown::Write);
        // Closing while data is still arriving resets the connection, and the reset can destroy our
        // last message ("cancelled") before the peer reads it. So wait briefly for the peer to leave.
        let deadline = Instant::now() + Duration::from_secs(2);
        let _ = self.sock.set_read_timeout(Some(Duration::from_millis(250)));
        let mut rest = [0u8; 16 * 1024];
        while Instant::now() < deadline {
            match self.sock.read(&mut rest) {
                Ok(0) => break,
                Ok(_) => {}
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
                Err(_) => break,
            }
        }
    }
}
