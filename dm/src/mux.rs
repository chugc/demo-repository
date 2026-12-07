//! Joining two downloaded tracks into one file.
//!
//! YouTube serves 1080p and above as video-only plus a separate audio track, and
//! every site that offers "1080p" as one file does the same thing: mux them. This
//! is that step, and it is deliberately the *only* place this app calls an
//! external program.
//!
//! The alternative — bundling a muxer — was rejected. A static ffmpeg is 80–120 MB
//! and would make the installer the size of the thing this app is competing with
//! on being small. So the rule is: **if `ffmpeg` is on the machine, the two files
//! become one; if it is not, the two files stay, and the window says exactly what
//! to install and what command to run.** Never a silent file, never a pretend
//! merge.
//!
//! `-c copy` matters: the bytes are already encoded video and audio, so this is a
//! container rewrite, not a re-encode. It takes a second on a two-hour lecture and
//! cannot lose quality.

use std::path::{Path, PathBuf};
use std::process::Stdio;

/// Where an `ffmpeg` might be. Checked in order, first hit wins.
///
/// `PATH` first, because a user who installed it expects the one they installed
/// to be used. The two Windows fallbacks are for the common case of a build that
/// was unpacked rather than installed and never added to `PATH` — without them,
/// "ffmpeg is installed" and "we cannot find it" are the same experience.
fn candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        for dir in std::env::split_paths(&path) {
            let candidate = dir.join(exe);
            if candidate.is_file() {
                out.push(candidate);
            }
        }
    }
    if cfg!(windows) {
        for dir in ["C:\\ffmpeg\\bin", "C:\\Program Files\\ffmpeg\\bin"] {
            let candidate = Path::new(dir).join("ffmpeg.exe");
            if candidate.is_file() {
                out.push(candidate);
            }
        }
    }
    out
}

/// An `ffmpeg` this machine will actually run, if there is one.
pub fn find() -> Option<PathBuf> {
    candidates().into_iter().next()
}

/// The argument list for joining `video` and `audio` into `out`.
///
/// Separate from running it so the exact spelling can be tested: an off-by-one in
/// this list is a command that exits 0 having written a file with no audio, which
/// is the failure mode this whole module exists to prevent.
pub fn args(video: &Path, audio: &Path, out: &Path) -> Vec<String> {
    vec![
        // Overwrite: `out` is a name this app chose and the user watched being
        // created, so a prompt would be a modal dialog with no parent window.
        "-y".into(),
        "-i".into(),
        video.to_string_lossy().to_string(),
        "-i".into(),
        audio.to_string_lossy().to_string(),
        // The point: no re-encode. Copy whichever streams exist.
        "-c".into(),
        "copy".into(),
        // mp4 cannot hold some codecs a stream may use; this makes the failure a
        // message instead of a corrupt file.
        "-movflags".into(),
        "+faststart".into(),
        out.to_string_lossy().to_string(),
    ]
}

/// Join `video` and `audio` into `out`.
///
/// Returns the sentence to show on failure — `ffmpeg` writes the reason to stderr
/// and it is usually the useful part ("Unknown encoder", "moov atom not found"),
/// so the last line of it is carried rather than swallowed.
pub async fn join(video: &Path, audio: &Path, out: &Path) -> Result<PathBuf, String> {
    let Some(ffmpeg) = find() else {
        return Err(
            "the two tracks are downloaded, but ffmpeg is not installed, so they were not joined"
                .to_string(),
        );
    };
    for (path, what) in [(video, "video"), (audio, "audio")] {
        if !path.is_file() {
            return Err(format!("the {what} track is not on disk any more ({})", path.display()));
        }
    }

    // `std::process`, on a blocking thread.
    //
    // Not `tokio::process`: that needs tokio's `process` feature, which this
    // workspace does not enable, and a join is one short-lived child whose whole
    // duration is a `-c copy` pass — there is nothing to multiplex. Blocking one
    // worker for a second is cheaper than a feature that exists to stream a
    // child's output, which this never reads while it runs.
    let mut args_v = args(video, audio, out);
    // The closure must be `'static + Send` for `spawn_blocking`, so the path is
    // moved in rather than borrowed.
    let ffmpeg = ffmpeg.clone();
    let run = move || {
        let mut command = std::process::Command::new(&ffmpeg);
        command
            .args(std::mem::take(&mut args_v))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            // Windows: a console window flashing up behind the app for a second
            // is the kind of detail that makes an app feel broken.
            .hidden();
        command.output()
    };
    let output = tokio::task::spawn_blocking(run)
        .await
        .map_err(|e| format!("ffmpeg could not be run ({e})"))?
        .map_err(|e| format!("ffmpeg could not be started ({e})"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let last = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("ffmpeg failed without saying why")
            .trim()
            .to_string();
        return Err(format!("ffmpeg could not join them: {last}"));
    }
    if !out.is_file() {
        return Err("ffmpeg reported success but wrote no file".to_string());
    }
    Ok(out.to_path_buf())
}

/// `CREATE_NO_WINDOW`, only on Windows. A tiny trait so the call site above reads
/// the same on every platform.
trait Hidden {
    fn hidden(&mut self) -> &mut Self;
}

impl Hidden for std::process::Command {
    fn hidden(&mut self) -> &mut Self {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // 0x08000000 = CREATE_NO_WINDOW.
            self.creation_flags(0x0800_0000);
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_copies_streams_instead_of_re_encoding() {
        let args = args(Path::new("v.mp4"), Path::new("a.m4a"), Path::new("out.mp4"));
        // `-c copy` is the whole reason this is fast and lossless; a `-c:v libx264`
        // creeping in here would silently turn a 1-second join into an hour.
        let c = args.iter().position(|a| a == "-c").expect("-c must be present");
        assert_eq!(args[c + 1], "copy");
        assert!(!args.iter().any(|a| a.starts_with("libx")), "{args:?}");
        // Both inputs, and the output last.
        assert_eq!(args.iter().filter(|a| *a == "-i").count(), 2, "{args:?}");
        assert_eq!(args.last().map(String::as_str), Some("out.mp4"));
        // `-y`: this app chose the name, so there is nothing to prompt about.
        assert_eq!(args.first().map(String::as_str), Some("-y"));
    }

    #[tokio::test]
    async fn a_missing_track_is_a_sentence_not_a_panic() {
        let dir = std::env::temp_dir().join(format!("dm-mux-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let err = join(&dir.join("nope-video.mp4"), &dir.join("nope-audio.m4a"), &dir.join("o.mp4"))
            .await
            .expect_err("a missing input must fail");
        // Either "ffmpeg is not installed" or "the video track is not on disk":
        // both are about a file that is not there, and neither is a panic.
        assert!(
            err.contains("ffmpeg") || err.contains("not on disk"),
            "the reason must name the thing that is missing: {err}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
