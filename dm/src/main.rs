//! download manager™ — Tauri entry point.
//!
//! The window is the OS WebView2, so the app is a few MB and starts in
//! milliseconds. Everything heavy (HTTP, disk, the range bridge) is here; the UI
//! is plain HTML/CSS/JS in `ui/` and talks over the commands below.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use download_manager::{bridge, engine, paths, state};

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
#[tauri::command]
async fn probe(url: String) -> Result<engine::Probe, String> {
    engine::probe_for_ui(&url).await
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
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            get_settings,
            set_settings,
            probe,
            load_tasks,
            save_tasks,
            start,
            pause,
            cancel,
            bridge_start,
            bridge_ticket,
            open_path,
            pause_all
        ])
        .run(tauri::generate_context!())
        .expect("error while running download manager");
}
