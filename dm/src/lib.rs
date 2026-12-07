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
// identity: the browser's cookie/referer/UA for one host. This is why a
// session-protected link downloads here at all — see `identity.rs` for the rule
// that headers never follow a redirect to another host.
pub mod identity;
// mux: joining a video-only track and its audio into one file, when the machine
// has ffmpeg. Never bundles a muxer — see `mux.rs` for why and for what the
// window says when there is none.
pub mod mux;
pub mod paths;
pub mod state;
// ytdl: a YouTube *watch page* is not a file either. This reads the player data
// out of the page and turns it into stream URLs — see `ytdl.rs` for the two
// limits that are stated rather than hidden (separate audio, signature cipher).
pub mod ytdl;
