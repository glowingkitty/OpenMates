//! Stable-channel resolution picks the newest exact `vX.Y.Z` release (npm `releaseChannel.ts`).
use super::{api_tags, feed_tags, resolve, select_latest};
use serde_json::json;

#[test]
fn picks_newest_exact_release_and_ignores_prereleases_and_cli_tags() {
    let tags = [
        "v0.9.0",
        "v0.31.0",
        "v0.4.12",
        "v0.32.0-rc.1",
        "openmates-v0.1.0-alpha.1",
        "dev",
    ];
    assert_eq!(select_latest(tags).as_deref(), Some("v0.31.0"));
    assert_eq!(select_latest(["dev", "v1.2"]), None);
}

#[test]
fn skips_draft_releases_in_api_payload() {
    let payload = json!([
        {"tag_name": "v0.40.0", "draft": true},
        {"tag_name": "v0.31.0", "draft": false},
        {"tag_name": "v0.30.0"}
    ]);
    assert_eq!(api_tags(&payload), vec!["v0.31.0"]);
}

#[test]
fn reads_release_tags_from_atom_feed() {
    let feed = r#"<link href="https://github.com/glowingkitty/OpenMates/releases/tag/v0.31.0"/>
<link href="https://github.com/glowingkitty/OpenMates/releases/tag/v0.30.2"/>"#;
    assert_eq!(feed_tags(feed), vec!["v0.31.0", "v0.30.2"]);
}

#[test]
fn passes_explicit_tags_through_without_network() {
    assert_eq!(resolve("dev").unwrap(), "dev");
    assert_eq!(resolve("v0.31.0").unwrap(), "v0.31.0");
}
