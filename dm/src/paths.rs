//! Where the app keeps its own files. All per-user, never Program Files: the
//! installer runs without admin rights and a download must not need elevation.
use std::path::PathBuf;

pub fn state_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("DM_STATE_DIR") {
        return PathBuf::from(dir);
    }
    #[cfg(windows)]
    {
        if let Some(base) = dirs::data_local_dir() {
            return base.join("download-manager");
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(base) = dirs::data_dir() {
            return base.join("download-manager");
        }
    }
    dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join(".download-manager")
}

pub fn settings_file() -> PathBuf {
    state_dir().join("settings.json")
}

pub fn tasks_file() -> PathBuf {
    state_dir().join("tasks.json")
}
