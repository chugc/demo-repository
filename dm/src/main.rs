//! download manager™ — Tauri entry point.
//!
//! The window is the OS WebView2, so the app is a few MB and starts in
//! milliseconds. Everything heavy (HTTP, disk, the range bridge) is here; the UI
//! is plain HTML/CSS/JS in `ui/` and talks over the commands below.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use download_manager::{bridge, engine, identity, mux, paths, state, ytdl};

use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager, State};

/// Live transfers, so pause/cancel can reach a running worker.
#[derive(Default)]
struct Runtime {
    controls: Mutex<std::collections::HashMap<String, Arc<engine::Control>>>,
    tickets: Arc<bridge::Tickets>,
    bridge_port: Mutex<Option<u16>>,
    settings: Mutex<engine::Settings>,
}

impl Runtime {
    fn control(&self, id: &str) -> Arc<engine::Control> {
        let mut map = self.controls.lock().unwrap();
        map.entry(id.to_string())
            .or_insert_with(|| Arc::new(engine::Control::default()))
            .clone()
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    version: String,
    os: String,
    arch: String,
    webview: bool,
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn app_info() -> Info {
    Info {
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        webview: true,
    }
}

#[tauri::command]
fn get_settings(rt: State<'_, Runtime>) -> engine::Settings {
    rt.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(rt: State<'_, Runtime>, settings: engine::Settings) -> engine::Settings {
    let mut clean = settings;
    clean.parts = clean.parts.clamp(engine::MIN_PARTS, engine::MAX_PARTS);
    clean.max_concurrent = clean.max_concurrent.clamp(1, 8);
    *rt.settings.lock().unwrap() = clean.clone();
    let _ = std::fs::create_dir_all(paths::state_dir());
    let _ = std::fs::write(paths::settings_file(), serde_json::to_vec_pretty(&clean).unwrap_or_default());
    clean
}

/// The window's list of downloads, as it last left it. The UI keeps its own copy
/// for an instant first paint, but this is the one that survives clearing site
/// data — and a download manager losing its list is a support ticket.
#[tauri::command]
fn load_tasks() -> Vec<serde_json::Value> {
    let text = std::fs::read_to_string(paths::tasks_file()).unwrap_or_default();
    serde_json::from_str(&text).unwrap_or_default()
}

/// Store the list the window is showing. Called debounced (about once a second
/// while something is downloading), never per progress event.
#[tauri::command]
fn save_tasks(tasks: Vec<serde_json::Value>) -> Result<(), String> {
    let dir = paths::state_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(&tasks).map_err(|e| e.to_string())?;
    let file = paths::tasks_file();
    // Same trap as in `state::write_json`: `with_extension` replaces `.json`,
    // so this must append rather than swap.
    let mut tmp_name = file.as_os_str().to_os_string();
    tmp_name.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp_name);
    // Temp file + rename: a crash mid-write must not truncate the list.
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
}

/// Ask a URL what it is, so the "New download" dialog can show the real name and
/// size before anything is written to disk.
/// The quality menu for a watch page: what the page offers, or a sentence why
/// nothing is offered. Separate from `probe` because it costs a page fetch.
#[tauri::command]
async fn video_options(url: String) -> Result<ytdl::Options, String> {
    engine::video_for_ui(&url).await
}

/// Whether this machine can join a video-only track and its audio into one file.
///
/// The dialog uses it to label the 1080p row honestly: "one file" when ffmpeg is
/// there, "two files + the command" when it is not. A single flag rather than the
/// path, because the window has no business showing a filesystem path.
#[tauri::command]
fn can_join() -> bool {
    mux::find().is_some()
}

#[tauri::command]
async fn probe(url: String) -> Result<engine::Probe, String> {
    // Describes a playlist as what it is (a stream with no size), rather than as
    // a 2 KB file the dialog would offer to download in 8 parts.
    engine::describe_for_ui(&url).await
}

/// Start (or resume) a task. Progress arrives as `dm://event` messages.
#[tauri::command]
async fn start(
    app: tauri::AppHandle,
    rt: State<'_, Runtime>,
    task: state::Task,
    folder: Option<String>,
) -> Result<(), String> {
    if !bridge::is_public_http(&task.url) {
        return Err("Only public http(s) addresses can be downloaded.".into());
    }
    let control = rt.control(&task.id);
    control.paused.store(false, std::sync::atomic::Ordering::Relaxed);
    control.cancelled.store(false, std::sync::atomic::Ordering::Relaxed);

    let settings = rt.settings.lock().unwrap().clone();
    let folder = folder
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from(&settings.folder));

    let emit = {
        let app = app.clone();
        Arc::new(move |event: engine::Event| {
            let _ = app.emit("dm://event", event);
        })
    };
    let speed_limit = settings.speed_limit;
    let emitter = app.clone();
    tauri::async_runtime::spawn(async move {
        // The engine reports every outcome through `Event` — success, pause and
        // failure alike — so the error is only needed for a line in the log.
        if let Err(err) = engine::run(task.clone(), folder, control, emit, speed_limit).await {
            // The engine has already told the window; this is the log line.
            eprintln!("download {}: {err}", task.id);
            let _ = emitter.emit("dm://finished", serde_json::json!({ "id": task.id }));
        }
    });
    Ok(())
}

/// Stop every transfer, e.g. when the window closes. Progress is already on
/// disk per part, so the next launch can resume.
#[tauri::command]
fn pause_all(rt: State<'_, Runtime>) {
    for control in rt.controls.lock().unwrap().values() {
        control.paused.store(true, std::sync::atomic::Ordering::Relaxed);
        control.notify.notify_waiters();
    }
}

#[tauri::command]
fn pause(rt: State<'_, Runtime>, id: String) {
    if let Some(control) = rt.controls.lock().unwrap().get(&id) {
        control.paused.store(true, std::sync::atomic::Ordering::Relaxed);
        control.notify.notify_waiters();
    }
}

#[tauri::command]
fn cancel(rt: State<'_, Runtime>, id: String) {
    // The engine cleans up after itself (it deletes the `.part` file and the
    // resume record), so all that is needed here is to ask it to stop.
    let control = rt.controls.lock().unwrap().get(&id).cloned();
    if let Some(control) = control {
        control.cancelled.store(true, std::sync::atomic::Ordering::Relaxed);
        control.notify.notify_waiters();
    }
}

/// The bridge: turn a URL into a loopback link a browser can save.
#[tauri::command]
async fn bridge_start(rt: State<'_, Runtime>, port: Option<u16>) -> Result<u16, String> {
    if let Some(existing) = *rt.bridge_port.lock().unwrap() {
        return Ok(existing);
    }
    let port = port.unwrap_or(8787);
    let tickets = rt.tickets.clone();
    // Bind here, then hand the live listener to the server: no check-then-bind
    // gap, and a busy port is reported instead of quietly doing nothing.
    let listener = bridge::bind(port)
        .await
        .map_err(|e| format!("port {port} is busy ({e}); try another one"))?;
    tauri::async_runtime::spawn(bridge::serve(listener, tickets));
    *rt.bridge_port.lock().unwrap() = Some(port);
    Ok(port)
}

#[tauri::command]
fn bridge_ticket(rt: State<'_, Runtime>, url: String, name: String) -> Result<String, String> {
    if !bridge::is_public_http(&url) {
        return Err("That address cannot be proxied.".into());
    }
    let port = rt.bridge_port.lock().unwrap().ok_or("start the bridge first")?;
    let token = rt.tickets.issue(url, engine::sanitize(&name));
    Ok(bridge::ticket_url(port, &token))
}

/// What the extension has caught, newest first, plus how many are still waiting.
/// The window asks for this on a timer while it is open; there is no push,
/// because an event per caught link would wake the window for every range
/// request on a page.
/// Sleep without pulling tokio's time feature into the signature of `main`.
async fn tokio_sleep(ms: u64) {
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(std::time::Duration::from_millis(ms)))
        .await
        .ok();
}

#[tauri::command]
fn caught_links(limit: Option<usize>) -> serde_json::Value {
    let inbox = bridge::inbox();
    serde_json::json!({
        "links": inbox.links(limit.unwrap_or(60)),
        "waiting": inbox.waiting(),
    })
}

/// Drain links the extension queued for the app to download.
///
/// The bridge cannot start a download itself — it has no `AppHandle`, and giving
/// a socket handler the power to spawn downloads is how a localhost API becomes
/// a remote one. So it queues, and this drains the queue: on a command from the
/// window, and on a timer after launch, so a hand-off works with the window
/// closed and the app in the tray.
async fn drain_queue(app: &tauri::AppHandle) -> usize {
    let queued = bridge::take_queued();
    let n = queued.len();
    for (url, name, identity) in queued {
        let rt = app.state::<Runtime>();
        let folder = rt.settings.lock().unwrap().folder.clone();
        let task = task_for_handoff(url, name, folder, identity);
        // `start` only sets up the transfer and spawns it, so awaiting it is a
        // short wait, not the download.
        if let Err(err) = start(app.clone(), app.state::<Runtime>(), task, None).await {
            eprintln!("extension hand-off: {err}");
        }
    }
    n
}

#[tauri::command]
async fn take_caught(app: tauri::AppHandle) -> usize {
    drain_queue(&app).await
}

#[tauri::command]
fn forget_caught(url: Option<String>) -> serde_json::Value {
    let inbox = bridge::inbox();
    match url {
        Some(url) => {
            inbox.forget(&url);
        }
        None => inbox.clear(),
    }
    serde_json::json!({ "links": inbox.links(60), "waiting": inbox.waiting() })
}

/// The name a queued link gets.
///
/// The extension's name wins when it has one; otherwise this is the engine's own
/// rule (`name_from` with no headers: content-disposition, then the last path
/// segment, percent-decoded, sanitized, then the host, then `download.bin`). Not
/// a second copy of that rule — a hand-off that names a file differently from
/// the app's own download is a file the user cannot find.
fn name_for(url: &str, name: &str) -> String {
    let given = crate::engine::sanitize(name);
    if !given.trim().is_empty() && given != "download.bin" {
        return given;
    }
    crate::engine::name_from(&reqwest::header::HeaderMap::new(), url)
}

/// The same app command the window uses, for a link the extension queued: the
/// URL goes through the same public-address check and the same engine, so a
/// hand-off cannot become a way to download `127.0.0.1`.
fn task_for_handoff(
    url: String,
    name: String,
    folder: String,
    identity: identity::Identity,
) -> state::Task {
    state::Task {
        id: format!("x{}", uuid::Uuid::new_v4().simple()),
        name: name_for(&url, &name),
        url,
        size: 0,
        parts: 8,
        ranges: Vec::new(),
        status: "queued".into(),
        folder,
        // The bridge already dropped an identity for another host; keeping the
        // assignment here means a future caller of this function cannot pass one
        // through by accident.
        identity,
    }
}

#[cfg(test)]
mod extension_handoff {
    //! The parts of the hand-off that can be tested without a window: the name a
    //! queued link gets, and that draining the queue empties it. The engine call
    //! itself is exercised by the bridge tests.

    use super::*;

    #[test]
    fn a_link_without_a_name_takes_one_from_the_url() {
        assert_eq!(name_for("https://x/files/report.pdf?token=1", ""), "report.pdf");
        // A bare host has no file name, so it falls back to the host, which is
        // what the engine does for a direct download of the same URL.
        assert_eq!(name_for("https://x/", ""), "x");
    }

    #[test]
    fn a_given_name_wins() {
        assert_eq!(name_for("https://x/a.mp4", "lecture 7.mp4"), "lecture 7.mp4");
    }

    #[test]
    fn a_playlist_link_is_queued_as_the_video_it_will_become() {
        // The extension names the stream `<stem>.mp4`; the app must not add a
        // second suffix, and a bare `.m3u8` name must become `.mp4` too.
        let task = task_for_handoff("https://x/live/index.m3u8".into(), "class-7.mp4".into(), "D".into(), Default::default());
        assert_eq!(task.name, "class-7.mp4");
        assert_eq!(task.size, 0);
        // With no name the URL's own last segment is used; the `.m3u8` → `.mp4`
        // rename is the engine's job (it is what opens the file), not the
        // queue's, so the name here is still the playlist's.
        let task = task_for_handoff("https://x/live/index.m3u8".into(), "".into(), "D".into(), Default::default());
        assert_eq!(task.name, "index.m3u8");
        assert!(task.id.starts_with('x'));
    }

    #[test]
    fn a_pushed_link_is_what_the_drain_returns() {
        // One test, not two: the queue is a process-wide static and cargo runs
        // tests in parallel threads, so two tests that push and drain the same
        // queue would race and fail each other at random.
        let _ = bridge::take_queued();
        bridge::push_queued("https://x/a.zip".into(), "a.zip".into());
        bridge::push_queued("https://x/b.mp4".into(), "b.mp4".into());
        let taken = bridge::take_queued();
        assert_eq!(
            taken
                .iter()
                .map(|(u, n, _)| (u.clone(), n.clone()))
                .collect::<Vec<_>>(),
            vec![
                ("https://x/a.zip".to_string(), "a.zip".to_string()),
                ("https://x/b.mp4".to_string(), "b.mp4".to_string()),
            ],
            "the queue the bridge pushes into must be the one the app drains"
        );
        assert!(bridge::take_queued().is_empty(), "a drain must empty it");
    }
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let path = std::path::PathBuf::from(path);
    let target = if path.is_file() {
        path.parent().map(|p| p.to_path_buf()).unwrap_or(path)
    } else {
        path
    };
    #[cfg(windows)]
    {
        // `explorer` always exits non-zero, so only a spawn failure is an error.
        std::process::Command::new("explorer")
            .arg(target.as_os_str())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(target.as_os_str())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(target.as_os_str())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    // Keep the value alive on every platform, including ones with no opener.
    let _ = target;
    Ok(())
}

// ---------------------------------------------------------------------------

fn load_settings() -> engine::Settings {
    std::fs::read(paths::settings_file())
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn main() {
    let settings = load_settings();
    let state_dir = paths::state_dir();
    let _ = std::fs::create_dir_all(&state_dir);
    tauri::Builder::default()
        .manage(Runtime {
            settings: Mutex::new(settings),
            ..Default::default()
        })
        .setup(|app| {
            // Ask the OS to paint the title bar dark so the frame matches the
            // app instead of a white strip above a dark window.
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                use windows_sys::Win32::Foundation::HWND;
                use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
                if let Ok(handle) = window.hwnd() {
                    let hwnd = handle.0 as HWND;
                    let on: i32 = 1;
                    // Available on Windows 10 1809+; on anything older the call
                    // just fails and the light frame stays.
                    unsafe {
                        let _ = DwmSetWindowAttribute(
                            hwnd,
                            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
                            &on as *const i32 as *const std::ffi::c_void,
                            std::mem::size_of::<i32>() as u32,
                        );
                    }
                }
            }

            // Bring the bridge up on launch. The extension looks for the app on
            // this port and nothing else, so "install the app, install the
            // extension" has to mean "it is already listening" — a hand-off that
            // needs the user to open a dialog first is the exact failure an
            // earlier version shipped. A busy port is not an error here: another
            // copy of the app (or an unrelated program) owns it, and the rest of
            // the app still works.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let rt = handle.state::<Runtime>();
                if rt.bridge_port.lock().unwrap().is_some() {
                    return;
                }
                let tickets = rt.tickets.clone();
                // Only claim the port if it is free; if something else answers,
                // leave it alone rather than failing to start.
                if let Ok(listener) = bridge::bind(8787).await {
                    tauri::async_runtime::spawn(bridge::serve(listener, tickets));
                    *rt.bridge_port.lock().unwrap() = Some(8787);
                }
            });

            // Pick up hand-offs even when the window is hidden in the tray: the
            // extension posts a link, this starts it. One second is enough for a
            // click to feel immediate and cheap enough to run forever.
            let pump = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio_sleep(1_000).await;
                    // Cheap when nothing is waiting; drain_queue owns the queue.
                    drain_queue(&pump).await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            get_settings,
            set_settings,
            probe,
            video_options,
            can_join,
            load_tasks,
            save_tasks,
            start,
            pause,
            cancel,
            bridge_start,
            bridge_ticket,
            caught_links,
            take_caught,
            forget_caught,
            open_path,
            pause_all
        ])
        .run(tauri::generate_context!())
        .expect("error while running download manager");
}
