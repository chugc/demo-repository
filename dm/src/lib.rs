//! download manager™ — the app as a library, so the engine can be tested with a
//! real HTTP server on a real socket (`tests/engine_http.rs`) instead of only
//! through a window.
//!
//! The binary in `main.rs` is a thin shell: state, commands, window. Everything
//! worth testing lives here and is `pub`.
pub mod bridge;
pub mod engine;
pub mod paths;
pub mod state;
