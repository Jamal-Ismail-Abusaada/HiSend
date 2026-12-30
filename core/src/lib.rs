//! HiSend core. All security and transfer decisions live here, never in a UI.
//!
//! Plain blocking I/O and threads are used on purpose: a handful of connections does not
//! need an async runtime, and leaving one out keeps the apps small.

#[cfg(target_os = "android")]
mod android;
mod discovery;
mod engine;
mod identity;
mod names;
mod session;
mod store;
mod util;
mod wire;

pub use engine::{Config, Engine, SendItem};
pub use names::{safe_relative_path, Target};
pub use store::{expand_paths, FolderStore, Store};
