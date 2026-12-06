//! The one thing a fixture cannot prove: that the parser still fits the page
//! YouTube actually serves.
//!
//! `ytdl_http.rs` proves the machinery — brace scanning, format classification,
//! byte-exact download — against a page this repository controls. It cannot prove
//! that `ytInitialPlayerResponse` is still spelled that way, or that the formats
//! still carry `contentLength`, because YouTube changes and a fixture does not.
//! That needs the network, so this file is **ignored by default** and CI stays
//! offline and deterministic.
//!
//! Run it by hand, from `dm/`, when the watch page stops offering qualities:
//!
//! ```text
//! cargo test --test ytdl_live -- --ignored --nocapture
//! ```
//!
//! It does not download a video (that would move hundreds of megabytes to prove
//! something about JSON); it reads one page and says what it found.

use download_manager::ytdl;

#[tokio::test]
#[ignore = "needs the live youtube.com page; run with --ignored"]
async fn the_real_watch_page_still_lists_direct_formats() {
    // Big Buck Bunny, Blender Foundation: public, long-lived, no music-licensing
    // bot wall, and served to the world rather than to signed-in accounts.
    let url = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";

    let video = match ytdl::extract(url).await {
        Ok(video) => video,
        Err(err) => panic!(
            "the live page could not be read: {err}\n\
             If this says the page has no player data, YouTube has changed the \
             embed or added a consent wall — `ytdl::extract` is the only place \
             that needs to change."
        ),
    };

    // A title and a duration: the two fields the window shows before a download.
    assert!(!video.title.is_empty(), "the page gave no title");
    assert!(video.duration > 0, "the page gave no duration");

    // The whole point: at least one format with a direct URL and its audio
    // inside it, so a single file plays.
    let playable: Vec<_> = video
        .formats
        .iter()
        .filter(|f| f.kind == "both" && f.url.is_some())
        .collect();
    assert!(
        !playable.is_empty(),
        "no direct audio+video format was found; kinds were: {:?}",
        video
            .formats
            .iter()
            .map(|f| (f.itag, f.kind.as_str(), f.url.is_some()))
            .collect::<Vec<_>>()
    );

    // And the choices the window would show must contain it, with a size to
    // compare — a row with no size is the "0 B" bug in another coat.
    let options = ytdl::choices(&video);
    assert!(!options.choices.is_empty());
    assert!(
        options.choices.iter().any(|c| c.kind == "progressive" && c.size > 0),
        "no progressive row carries a size: {:?}",
        options
            .choices
            .iter()
            .map(|c| (&c.kind, c.itag, c.size))
            .collect::<Vec<_>>()
    );

    println!(
        "{} — {}:{:02} by {}\n{} choice(s):\n  {}\nnote: {}",
        video.title,
        video.duration / 60,
        video.duration % 60,
        video.author,
        options.choices.len(),
        options
            .choices
            .iter()
            .map(|c| c.label.as_str())
            .collect::<Vec<_>>()
            .join("\n  "),
        options.note
    );
}
