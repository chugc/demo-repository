//! download manager™ — the app as a library, so the engine can be tested with a
//! real HTTP server on a real socket (`tests/engine_http.rs`) instead of only
//! through a window.
//!
//! The binary in `main.rs` is a thin shell: state, commands, window. Everything
//! worth testing lives here and is `pub`.
pub mod bridge;
pub mod engine;
// HLS: a playlist of segments is not a file, so it needs its own reader. See
// `hls.rs` for what is supported (plain, AES-free, live) and what is refused
// (DRM) with a sentence instead of a broken file.
pub mod hls;
pub mod paths;
pub mod state;
