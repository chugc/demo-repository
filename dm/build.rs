fn main() {
    // Only generates the resource/icon plumbing; the icon itself is made by
    // scripts/make-dm-icons.mjs so the repo needs no image dependency.
    tauri_build::build()
}
