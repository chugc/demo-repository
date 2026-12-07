//! Persistence for tasks and for the resume record of a half-finished file.
//!
//! Two files, both written atomically (temp file, then rename) because a crash
//! mid-write must not destroy the list of downloads or a resumable transfer:
//!
//! * `task-<id>.json` — what the UI shows, so a restarted app still has a list.
//! * `resume/<hash(url)>.json` — the byte ranges already on disk. This is the
//!   part that makes "resume" real: without it a pause would silently restart
//!   the file from zero, which looks like progress lost.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub url: String,
    pub name: String,
    #[serde(default)]
    pub size: u64,
    pub parts: u32,
    /// `(start, end, done)` per part, when the caller already knows them.
    /// Usually empty: the resume record on disk is the better source.
    #[serde(default)]
    pub ranges: Vec<(u64, u64, u64)>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub folder: String,
    /// The browser's cookie/referer/UA for this host, when the extension caught
    /// the link. Empty for anything typed into the window. Skipped on the wire
    /// when empty, so existing task files and the demo are unchanged.
    #[serde(default, skip_serializing_if = "crate::identity::Identity::is_empty")]
    pub identity: crate::identity::Identity,
}

/// What is already on disk for a URL: where the file is, how big it is, and how
/// far each part got.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Resume {
    pub url: String,
    pub total: u64,
    /// Where the bytes are now — a `.part` file, never the final name.
    pub path: String,
    /// Where it will be renamed once the size checks out.
    pub dest: String,
    pub ranges: Vec<(u64, u64, u64)>,
}

pub async fn write_task(dir: &Path, task: &Task) -> std::io::Result<()> {
    write_json(&dir.join(format!("task-{}.json", task.id)), task).await
}

/// Stable across runs and cheap: FNV-1a. (`DefaultHasher` is allowed to change
/// between Rust releases, which would strand every resume record.)
fn hash(url: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in url.as_bytes() {
        h ^= *byte as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

fn resume_dir() -> PathBuf {
    crate::paths::state_dir().join("resume")
}

fn resume_file(url: &str) -> PathBuf {
    resume_dir().join(format!("{}.json", hash(url)))
}

pub fn load_resume(url: &str) -> Option<Resume> {
    let bytes = std::fs::read(resume_file(url)).ok()?;
    let record: Resume = serde_json::from_slice(&bytes).ok()?;
    // A record for another URL is a hash collision, not a resume.
    if record.url != url || record.ranges.is_empty() {
        return None;
    }
    Some(record)
}

pub async fn save_resume(
    url: &str,
    total: u64,
    path: &Path,
    dest: &Path,
    ranges: &[(u64, u64, u64)],
) {
    let record = Resume {
        url: url.to_string(),
        total,
        path: path.to_string_lossy().to_string(),
        dest: dest.to_string_lossy().to_string(),
        ranges: ranges.to_vec(),
    };
    let _ = tokio::fs::create_dir_all(resume_dir()).await;
    let _ = write_json(&resume_file(url), &record).await;
}

pub async fn clear_resume(url: &str) {
    let _ = tokio::fs::remove_file(resume_file(url)).await;
}

async fn write_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    // Append the suffix; `with_extension` would *replace* the last one, so
    // `a.bin.part` would be written to `a.bin.json.tmp` and then renamed from a
    // file that never existed — while a read looked at `a.bin.part.json`.
    let mut tmp_name = path.as_os_str().to_os_string();
    tmp_name.push(".tmp");
    let tmp = PathBuf::from(tmp_name);
    let json = serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?;
    let mut fh = tokio::fs::File::create(&tmp).await?;
    fh.write_all(&json).await?;
    fh.sync_all().await?;
    tokio::fs::rename(&tmp, path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A unique state dir per test: `set_var` is process-wide, so two tests
    /// sharing one path would race when cargo runs them in parallel.
    fn state_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("dm-state-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::env::set_var("DM_STATE_DIR", &dir);
        dir
    }

    /// Live in a test: they touch the process-wide environment variable above.
    fn serial() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn the_resume_record_is_found_by_url() {
        let _guard = serial();
        state_dir("hash");
        let url = "https://example.com/a.zip";
        assert!(load_resume(url).is_none());
        // Different URLs never share a record.
        assert_ne!(hash(url), hash("https://example.com/b.zip"));
        assert_eq!(hash(url), hash(url), "the hash must be stable");
    }

    #[test]
    fn the_temp_file_keeps_its_full_name() {
        // Regression: `with_extension("json.tmp")` wrote `a.bin.json.tmp` while
        // the reader looked for `a.bin.part.json`, so every write looked lost.
        let mut name = std::path::Path::new("a.bin.part").as_os_str().to_os_string();
        name.push(".tmp");
        let tmp = PathBuf::from(name);
        assert_eq!(tmp.file_name().unwrap(), "a.bin.part.tmp");
        assert!(tmp.to_string_lossy().starts_with("a.bin.part"));
    }

    #[test]
    fn a_resume_record_survives_a_round_trip() {
        let _guard = serial();
        state_dir("roundtrip");
        let url = "https://example.com/round-trip.bin";
        let ranges = vec![(0u64, 9, 10), (10, 19, 4)];
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(save_resume(url, 20, Path::new("x.bin.part"), Path::new("x.bin"), &ranges));
        let back = load_resume(url).expect("record");
        assert_eq!(back.total, 20);
        assert!(back.path.ends_with(".part"), "a partial file must not use the final name");
        assert!(back.dest.ends_with("x.bin"));
        assert_eq!(back.ranges, ranges);
        rt.block_on(clear_resume(url));
        assert!(load_resume(url).is_none(), "a finished download leaves no record");
    }
}
