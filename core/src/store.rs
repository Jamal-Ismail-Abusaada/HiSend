//! Where received files go, and where sent files come from.

use crate::engine::SendItem;
use crate::names::numbered;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};

/// Implemented by `FolderStore` on computers and by the Kotlin bridge on Android.
pub trait Store: Send + Sync {
    /// Opens a partial file, readable and writable. `resume` keeps what is already there.
    fn open(&self, transfer: &str, index: usize, path: &str, size: u64, resume: bool) -> io::Result<File>;
    /// Makes a verified file visible to the user and returns the name it really got.
    fn finish(&self, transfer: &str, index: usize, path: &str, modified_ms: u64) -> io::Result<String>;
    /// Removes everything unfinished of a transfer.
    fn abort(&self, transfer: &str);
    fn free_space(&self) -> Option<u64>;
    fn open_source(&self, source: &str) -> io::Result<File> {
        File::open(source)
    }
}

const PARTIAL: &str = ".hisend-partial";

pub struct FolderStore {
    root: Mutex<PathBuf>,
}

impl FolderStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root: Mutex::new(root) }
    }
    pub fn root(&self) -> PathBuf {
        self.root.lock().unwrap().clone()
    }
    pub fn set_root(&self, root: PathBuf) {
        *self.root.lock().unwrap() = root;
    }
    fn partial_dir(&self, transfer: &str) -> PathBuf {
        self.root().join(PARTIAL).join(transfer)
    }
    fn partial(&self, transfer: &str, index: usize) -> PathBuf {
        // Never derived from the sender's file name.
        self.partial_dir(transfer).join(format!("{index}.part"))
    }
}

impl Store for FolderStore {
    fn open(&self, transfer: &str, index: usize, _path: &str, _size: u64, resume: bool) -> io::Result<File> {
        fs::create_dir_all(self.partial_dir(transfer))?;
        OpenOptions::new().read(true).write(true).create(true).truncate(!resume).open(self.partial(transfer, index))
    }

    fn finish(&self, transfer: &str, index: usize, path: &str, modified_ms: u64) -> io::Result<String> {
        let from = self.partial(transfer, index);
        // Mark first: writing the side stream may touch the modification time.
        mark_from_network(&from);
        if modified_ms > 0 {
            if let Ok(file) = OpenOptions::new().write(true).open(&from) {
                let _ = file.set_modified(UNIX_EPOCH + Duration::from_millis(modified_ms));
            }
        }
        let root = self.root();
        for n in 0..10_000 {
            let name = if n == 0 { path.to_string() } else { numbered(path, n) };
            let to = root.join(&name);
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)?;
            }
            match move_without_replacing(&from, &to) {
                Ok(()) => {
                    let _ = fs::remove_dir(self.partial_dir(transfer));
                    let _ = fs::remove_dir(root.join(PARTIAL));
                    return Ok(name);
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(io::ErrorKind::AlreadyExists, "too many files with this name"))
    }

    fn abort(&self, transfer: &str) {
        let _ = fs::remove_dir_all(self.partial_dir(transfer));
        let _ = fs::remove_dir(self.root().join(PARTIAL));
    }

    fn free_space(&self) -> Option<u64> {
        free_space(&self.root())
    }
}

#[cfg(windows)]
fn wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    fn GetDiskFreeSpaceExW(dir: *const u16, available: *mut u64, total: *mut u64, free: *mut u64) -> i32;
}

#[cfg(windows)]
fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    let (from, to) = (wide(from), wide(to));
    // Flag 0: fail when the destination exists. The check and the move are one atomic step.
    // SAFETY: both buffers are NUL-terminated and outlive the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)?;
    fs::remove_file(from)
}

#[cfg(windows)]
fn free_space(dir: &Path) -> Option<u64> {
    let dir = wide(dir);
    let mut available = 0u64;
    // SAFETY: `dir` is NUL-terminated, `available` is a valid out pointer, the others may be null.
    let ok = unsafe { GetDiskFreeSpaceExW(dir.as_ptr(), &mut available, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(available)
}

#[cfg(not(windows))]
fn free_space(_: &Path) -> Option<u64> {
    None
}

/// Windows "downloaded file" mark. It is a side stream: the file's bytes do not change.
#[cfg(windows)]
fn mark_from_network(path: &Path) {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let _ = fs::write(PathBuf::from(stream), b"[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(not(windows))]
fn mark_from_network(_: &Path) {}

/// Expands files and folders picked on a computer. Links are skipped, never followed.
pub fn expand_paths(paths: &[PathBuf]) -> io::Result<Vec<SendItem>> {
    let mut out = Vec::new();
    for path in paths {
        let base = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !base.is_empty() {
            walk(path, base, &mut out)?;
        }
    }
    Ok(out)
}

fn walk(path: &Path, name: String, out: &mut Vec<SendItem>) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    if meta.is_dir() {
        let mut entries: Vec<_> = fs::read_dir(path)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            walk(&entry.path(), format!("{name}/{}", entry.file_name().to_string_lossy()), out)?;
        }
    } else if meta.is_file() {
        let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
        out.push(SendItem {
            path: name,
            size: meta.len(),
            modified_ms: modified.map(|d| d.as_millis() as u64).unwrap_or(0),
            source: path.to_string_lossy().into_owned(),
        });
    }
    Ok(())
}
