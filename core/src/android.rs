//! The bridge to Kotlin (`app.hisend.Core`). One engine lives as long as the app process.

use crate::engine::{Config, Engine};
use crate::store::Store;
use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use jni::sys::{jint, jlong, jstring};
use jni::{JNIEnv, JavaVM};
use std::fs::File;
use std::io;
use std::os::fd::FromRawFd;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

static ENGINE: OnceLock<Engine> = OnceLock::new();

/// Android decides where files live, so every file is opened by Kotlin and handed over as a
/// file descriptor. The bytes themselves never pass through Java.
struct KotlinStore {
    vm: JavaVM,
    target: GlobalRef,
}

impl KotlinStore {
    fn call<T>(&self, run: impl FnOnce(&mut JNIEnv, &JObject) -> jni::errors::Result<T>) -> io::Result<T> {
        let mut env = self.vm.attach_current_thread().map_err(io::Error::other)?;
        // The frame frees local references, which would otherwise pile up on long transfers.
        let result = env.with_local_frame(16, |env| {
            let result = run(env, self.target.as_obj());
            if env.exception_check()? {
                env.exception_clear()?;
            }
            result
        });
        result.map_err(io::Error::other)
    }
    fn file(&self, fd: io::Result<jint>) -> io::Result<File> {
        match fd? {
            // SAFETY: Kotlin detached this descriptor, so nobody else owns or closes it.
            fd if fd >= 0 => Ok(unsafe { File::from_raw_fd(fd) }),
            _ => Err(io::Error::other("the system did not open the file")),
        }
    }
}

impl Store for KotlinStore {
    fn open(&self, transfer: &str, index: usize, path: &str, size: u64, resume: bool) -> io::Result<File> {
        let fd = self.call(|env, target| {
            let (transfer, path) = (env.new_string(transfer)?, env.new_string(path)?);
            let args = [JValue::from(&transfer), JValue::Int(index as jint), JValue::from(&path), JValue::Long(size as jlong), JValue::Bool(resume as u8)];
            env.call_method(target, "openSink", "(Ljava/lang/String;ILjava/lang/String;JZ)I", &args)?.i()
        });
        self.file(fd)
    }

    fn finish(&self, transfer: &str, index: usize, path: &str, modified_ms: u64) -> io::Result<String> {
        let name = self.call(|env, target| {
            let (transfer, path) = (env.new_string(transfer)?, env.new_string(path)?);
            let args = [JValue::from(&transfer), JValue::Int(index as jint), JValue::from(&path), JValue::Long(modified_ms as jlong)];
            let name = env.call_method(target, "finishSink", "(Ljava/lang/String;ILjava/lang/String;J)Ljava/lang/String;", &args)?.l()?;
            if name.is_null() {
                return Ok(None);
            }
            let name = JString::from(name);
            let name = env.get_string(&name)?.into();
            Ok(Some(name))
        })?;
        name.ok_or_else(|| io::Error::other("the system did not save the file"))
    }

    fn abort(&self, transfer: &str) {
        let _ = self.call(|env, target| {
            let transfer = env.new_string(transfer)?;
            env.call_method(target, "abort", "(Ljava/lang/String;)V", &[JValue::from(&transfer)])?.v()
        });
    }

    fn free_space(&self) -> Option<u64> {
        let free = self.call(|env, target| env.call_method(target, "freeSpace", "()J", &[])?.j()).ok()?;
        u64::try_from(free).ok()
    }

    fn open_source(&self, source: &str) -> io::Result<File> {
        let fd = self.call(|env, target| {
            let source = env.new_string(source)?;
            env.call_method(target, "openSource", "(Ljava/lang/String;)I", &[JValue::from(&source)])?.i()
        });
        self.file(fd)
    }
}

fn text(env: &mut JNIEnv, value: &JString) -> String {
    env.get_string(value).map(Into::into).unwrap_or_default()
}

fn give(env: &JNIEnv, value: &str) -> jstring {
    env.new_string(value).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "system" fn Java_app_hisend_Core_start(mut env: JNIEnv, _: JClass, dir: JString, name: JString, kind: JString, store: JObject) -> jstring {
    if ENGINE.get().is_some() {
        return give(&env, "");
    }
    let (dir, name, kind) = (text(&mut env, &dir), text(&mut env, &name), text(&mut env, &kind));
    let mut run = || -> Result<Engine, String> {
        let vm = env.get_java_vm().map_err(|e| e.to_string())?;
        let target = env.new_global_ref(&store).map_err(|e| e.to_string())?;
        let store = Arc::new(KotlinStore { vm, target });
        Engine::start(Config { data_dir: dir.into(), name, kind, port: crate::engine::PORT, discovery: true, store }).map_err(|e| e.to_string())
    };
    let error = match run() {
        Ok(engine) => {
            let _ = ENGINE.set(engine);
            String::new()
        }
        Err(e) => e,
    };
    give(&env, &error)
}

#[no_mangle]
pub extern "system" fn Java_app_hisend_Core_await(env: JNIEnv, _: JClass, since: jlong, timeout_ms: jlong) -> jstring {
    let state = ENGINE.get().map(|e| e.wait(since.max(0) as u64, Duration::from_millis(timeout_ms.max(0) as u64)));
    give(&env, state.as_deref().unwrap_or("{}"))
}

#[no_mangle]
pub extern "system" fn Java_app_hisend_Core_command(mut env: JNIEnv, _: JClass, json: JString) -> jstring {
    let json = text(&mut env, &json);
    let reply = ENGINE.get().map(|e| e.command(&json));
    give(&env, reply.as_deref().unwrap_or(r#"{"error":"not_ready"}"#))
}
