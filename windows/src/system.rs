//! The few Windows calls we need. Declared here instead of pulling in a large library.

#[cfg(windows)]
mod imp {
    use std::ptr::{null, null_mut};

    type Handle = *mut core::ffi::c_void;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(security: *const core::ffi::c_void, owner: i32, name: *const u16) -> Handle;
        fn GetLastError() -> u32;
        fn SetThreadExecutionState(flags: u32) -> u32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> Handle;
        fn SetForegroundWindow(window: Handle) -> i32;
        fn ShowWindow(window: Handle, how: i32) -> i32;
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(window: Handle, verb: *const u16, file: *const u16, args: *const u16, dir: *const u16, show: i32) -> Handle;
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(Some(0)).collect()
    }

    /// Two copies would fight over one identity. The second one shows the first and leaves.
    pub fn first_instance() -> bool {
        const ALREADY_EXISTS: u32 = 183;
        const RESTORE: i32 = 9;
        let (name, title) = (wide("Local\\app.hisend.trial"), wide("HiSend"));
        // SAFETY: the strings are NUL-terminated and outlive the calls. The mutex is meant to live
        // until the process ends, so its handle is not closed.
        unsafe {
            let mutex = CreateMutexW(null(), 0, name.as_ptr());
            if mutex.is_null() || GetLastError() != ALREADY_EXISTS {
                return true;
            }
            let window = FindWindowW(null(), title.as_ptr());
            if !window.is_null() {
                ShowWindow(window, RESTORE);
                SetForegroundWindow(window);
            }
        }
        false
    }

    /// Applies to the calling thread until it is called again.
    pub fn keep_awake(on: bool) {
        const CONTINUOUS: u32 = 0x8000_0000;
        const SYSTEM: u32 = 1;
        // SAFETY: takes no pointers.
        unsafe { SetThreadExecutionState(if on { CONTINUOUS | SYSTEM } else { CONTINUOUS }) };
    }

    pub fn open_url(url: &str) {
        let (verb, url) = (wide("open"), wide(url));
        // SAFETY: the strings are NUL-terminated and outlive the call.
        unsafe { ShellExecuteW(null_mut(), verb.as_ptr(), url.as_ptr(), null(), null(), 1) };
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn first_instance() -> bool {
        true
    }
    pub fn keep_awake(_: bool) {}
    pub fn open_url(_: &str) {}
}

pub use imp::*;
