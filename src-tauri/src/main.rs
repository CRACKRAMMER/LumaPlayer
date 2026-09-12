//! The desktop binary's entry point.
//!
//! Two lines, because everything that could be asserted belongs in the library
//! where `cargo test` can reach it. A `main.rs` with logic in it is logic that is
//! only exercised by launching a GUI, which on a build machine is logic that is
//! not exercised at all.
//!
//! The `windows_subsystem` attribute is not a stylistic choice: without it a
//! Windows build opens a console window behind the player, every time, for a
//! program that has nothing to say there. It is applied to release builds only,
//! so that a debug build keeps the stderr that `cargo run` is being used to read.

// Prevents an additional console window on Windows in release. DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    luma_desktop_lib::run();
}
