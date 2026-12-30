//! A device without a screen, for testing the real apps against. It says yes to everything.
//!   peer send <address> <path>...
//!   peer receive <folder> <port>

use hisend_core::{expand_paths, Config, Engine, FolderStore};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let sending = args[0] == "send";
    let home = std::env::temp_dir().join(format!("hisend-peer-{}", args[0]));
    let inbox = if sending { home.join("inbox") } else { PathBuf::from(&args[1]) };
    let port = if sending { 0 } else { args[2].parse().unwrap() };
    let store = Arc::new(FolderStore::new(inbox));
    let engine = Engine::start(Config { data_dir: home, name: "Test peer".into(), kind: "computer".into(), port, discovery: false, store }).unwrap();
    let run = |command: Value| -> Value { serde_json::from_str(&engine.command(&command.to_string())).unwrap() };
    run(json!({"cmd":"receiving","on":!sending}));
    if sending {
        let paths: Vec<PathBuf> = args[2..].iter().map(PathBuf::from).collect();
        let peer = run(json!({"cmd":"address","address":args[1]}))["id"].clone();
        println!("{}", run(json!({"cmd":"send","peer":peer,"items":expand_paths(&paths).unwrap()})));
    }
    let deadline = Instant::now() + Duration::from_secs(300);
    let (mut version, mut last) = (0, String::new());
    while Instant::now() < deadline {
        let state: Value = serde_json::from_str(&engine.wait(version, Duration::from_secs(1))).unwrap();
        version = state["version"].as_u64().unwrap();
        let t = &state["transfers"][0];
        let status = t["status"].as_str().unwrap_or("").to_string();
        if status == last {
            continue;
        }
        println!("{status} {} {}", t["code"].as_str().unwrap_or(""), t["error"].as_str().unwrap_or(""));
        if (sending && status == "compare") || status == "request" {
            run(json!({"cmd":"answer","id":t["id"],"yes":true}));
        }
        if matches!(status.as_str(), "done" | "failed" | "cancelled" | "declined") {
            println!("{:.1} MB in {:.1}s", t["total"].as_f64().unwrap() / 1e6, 300.0 - deadline.duration_since(Instant::now()).as_secs_f64());
            std::process::exit((status != "done") as i32);
        }
        last = status;
    }
    std::process::exit(2);
}
