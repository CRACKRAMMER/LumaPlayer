//! Tauri's build step.
//!
//! It reads `tauri.conf.json`, generates the context `tauri::generate_context!`
//! expands, embeds the frontend assets listed in `build.frontendDist`, and
//! compiles the ACL from `capabilities/`. The permissions are resolved at
//! *compile* time — a capability naming a permission that does not exist is a
//! build failure, not a runtime one — which is the reason this is not optional.
//!
//! `tauri_build::build()` also emits the `cargo:rerun-if-changed` lines for the
//! config and the capability files, so editing a capability rebuilds without
//! anyone having to remember `cargo clean`.
//!
//! ## Why nothing else is here
//!
//! The reflex is to add `println!("cargo:rerun-if-changed=…")` for the crates in
//! this workspace. It is not needed: path dependencies inside the same workspace
//! are already tracked by Cargo itself, and a hand-written rule that agrees with
//! Cargo is one more thing that can be wrong.

fn main() {
    tauri_build::build()
}
