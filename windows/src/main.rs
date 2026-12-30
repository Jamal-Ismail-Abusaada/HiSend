//! The Windows window around the shared engine.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod system;

use hisend_core::{expand_paths, Config, Engine, FolderStore, SendItem};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager, State, UserAttentionType, WebviewWindow, WindowEvent};

struct App {
    engine: Arc<Engine>,
    store: Arc<FolderStore>,
    data: PathBuf,
    /// A transfer is running, so closing the window asks first.
    busy: Arc<AtomicBool>,
}

#[tauri::command(async)]
fn state(app: State<App>) -> String {
    app.engine.wait(0, Duration::ZERO)
}

#[tauri::command(async)]
fn command(app: State<App>, json: String) -> String {
    app.engine.command(&json)
}

/// Shows the Windows dialog. An empty list means it was closed without a choice.
#[tauri::command(async)]
fn choose(window: WebviewWindow, folder: bool) -> Result<Vec<SendItem>, String> {
    let dialog = rfd::FileDialog::new().set_parent(&window);
    let paths = if folder { dialog.pick_folder().map(|p| vec![p]) } else { dialog.pick_files() };
    expand_paths(&paths.unwrap_or_default()).map_err(|_| "read_failed".into())
}

/// Files and folders dropped on the window.
#[tauri::command(async)]
fn dropped(paths: Vec<PathBuf>) -> Result<Vec<SendItem>, String> {
    expand_paths(&paths).map_err(|_| "read_failed".into())
}

#[tauri::command(async)]
fn folder(app: State<App>) -> String {
    app.store.root().to_string_lossy().into_owned()
}

#[tauri::command(async)]
fn change_folder(window: WebviewWindow, app: State<App>) -> String {
    // Half-received files live in the current folder.
    if !app.busy.load(SeqCst) {
        if let Some(path) = rfd::FileDialog::new().set_parent(&window).set_directory(app.store.root()).pick_folder() {
            let _ = std::fs::write(app.data.join("folder.txt"), path.to_string_lossy().as_bytes());
            app.store.set_root(path);
        }
    }
    app.store.root().to_string_lossy().into_owned()
}

#[tauri::command(async)]
fn open_folder(app: State<App>) {
    let root = app.store.root();
    let _ = std::fs::create_dir_all(&root);
    let _ = std::process::Command::new("explorer.exe").arg(root).spawn();
}

#[tauri::command(async)]
fn open_link(url: String) {
    // Received text is untrusted: only web addresses, never a program or a local path.
    let lower = url.to_ascii_lowercase();
    let web = lower.starts_with("https://") || lower.starts_with("http://");
    if web && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"') {
        system::open_url(&url);
    }
}

#[tauri::command]
fn quit(handle: tauri::AppHandle) {
    handle.exit(0);
}

fn saved_folder(data: &Path) -> Option<PathBuf> {
    let path = PathBuf::from(std::fs::read_to_string(data.join("folder.txt")).ok()?);
    path.is_dir().then_some(path)
}

/// Pushes every change to the page and keeps the computer awake during transfers.
fn follow(engine: Arc<Engine>, window: WebviewWindow, busy: Arc<AtomicBool>) {
    let mut version = 0;
    let mut asking = false;
    loop {
        let json = engine.wait(version, Duration::from_secs(30));
        let Ok(state) = serde_json::from_str::<Value>(&json) else { continue };
        version = state["version"].as_u64().unwrap_or(version);
        let empty = Vec::new();
        let transfers = state["transfers"].as_array().unwrap_or(&empty);
        let is = |t: &Value, any: &[&str]| any.contains(&t["status"].as_str().unwrap_or(""));
        let active = transfers.iter().any(|t| !is(t, &["done", "declined", "cancelled", "failed"]));
        if busy.swap(active, SeqCst) != active {
            system::keep_awake(active);
        }
        let asks = transfers.iter().any(|t| t["out"] == false && is(t, &["compare", "request"]));
        if asks && !asking {
            let _ = window.request_user_attention(Some(UserAttentionType::Critical));
        }
        asking = asks;
        let _ = window.emit("state", json);
    }
}

fn main() {
    if !system::first_instance() {
        return;
    }
    tauri::Builder::default()
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            let downloads = app.path().download_dir().or_else(|_| app.path().home_dir())?;
            let store = Arc::new(FolderStore::new(saved_folder(&data).unwrap_or(downloads.join("HiSend"))));
            let first = !data.join("state.json").exists();
            let engine = Arc::new(Engine::start(Config {
                data_dir: data.clone(),
                name: std::env::var("COMPUTERNAME").unwrap_or_default(),
                kind: "computer".into(),
                port: 47655,
                discovery: true,
                store: store.clone(),
            })?);
            if first {
                engine.command(r#"{"cmd":"receiving","on":true}"#);
            }
            let busy = Arc::new(AtomicBool::new(false));
            let window = app.get_webview_window("main").ok_or("no window")?;
            app.manage(App { engine: engine.clone(), store, data, busy: busy.clone() });
            let (shown, closing) = (window.clone(), busy.clone());
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if closing.load(SeqCst) {
                        api.prevent_close();
                        let _ = shown.emit("closing", ());
                    }
                }
            });
            window.show()?;
            std::thread::spawn(move || follow(engine, window, busy));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![state, command, choose, dropped, folder, change_folder, open_folder, open_link, quit])
        .run(tauri::generate_context!())
        .expect("HiSend could not open its window");
}
