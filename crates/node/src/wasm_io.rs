use anyhow::Context;
use serde_json::{Value, json};
// A single worker owns one WASM instance. No pointers from JS are dereferenced by Rust.
use std::cell::RefCell;
thread_local! {
    static DATA: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare(size: u32) -> *mut u8 {
    DATA.with_borrow_mut(|data| {
        data.resize(size as usize, 0);
        data.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn execute() -> u32 {
    let request = DATA.with_borrow(|data| serde_json::from_slice::<Value>(data).context("invalid command"));
    let reply = match request.and_then(crate::invoke) {
        Ok(v) => v,
        Err(e) => json!({"error":format!("{e:#}")}),
    };
    DATA.with_borrow_mut(|out| {
        out.clear();
        serde_json::to_writer(&mut *out, &reply).expect("serialize reply");
        out.len() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn result() -> *const u8 {
    DATA.with_borrow(|data| data.as_ptr())
}
