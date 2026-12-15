//! Resolve the `stable` image channel to the newest exact OpenMates release tag
//! (`vX.Y.Z`), for `server install` and `server update` (native CLI adapter).
//! Mirrors npm `releaseChannel.ts`: GitHub's release API (optional
//! `GITHUB_TOKEN`), falling back to the public release feed when the API's
//! per-network hourly limit answers 403/429, e.g. many attendees behind one NAT.
//! There is no literal `:stable` image tag on the registry.

use crate::error::{Error, Result};
use serde_json::Value;
use std::time::Duration;

const RELEASES_URL: &str =
    "https://api.github.com/repos/glowingkitty/OpenMates/releases?per_page=100";
const RELEASE_FEED_URL: &str = "https://github.com/glowingkitty/OpenMates/releases.atom";
const HINT: &str = "Could not find the newest OpenMates release on GitHub. Set GITHUB_TOKEN, or pass an exact release with --image-tag vX.Y.Z.";

/// `vX.Y.Z` parsed into numbers; anything else (prereleases, CLI tags) is `None`.
fn exact_version(tag: &str) -> Option<[u64; 3]> {
    let mut parts = tag.strip_prefix('v')?.split('.');
    let mut version = [0; 3];
    for slot in &mut version {
        let part = parts.next()?;
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *slot = part.parse().ok()?;
    }
    parts.next().is_none().then_some(version)
}

/// Newest exact release tag among `tags`, or `None` when there is none.
pub(super) fn select_latest<'a>(tags: impl IntoIterator<Item = &'a str>) -> Option<String> {
    tags.into_iter()
        .filter_map(|tag| exact_version(tag).map(|version| (version, tag)))
        .max_by_key(|(version, _)| *version)
        .map(|(_, tag)| tag.to_owned())
}

/// Tags of non-draft releases in a GitHub release API payload.
pub(super) fn api_tags(payload: &Value) -> Vec<&str> {
    payload
        .as_array()
        .into_iter()
        .flatten()
        .filter(|release| release["draft"] == Value::Bool(false))
        .filter_map(|release| release["tag_name"].as_str())
        .collect()
}

/// Release tags linked from the public Atom feed (`/releases/tag/<tag>`).
pub(super) fn feed_tags(feed: &str) -> Vec<&str> {
    feed.split("/releases/tag/")
        .skip(1)
        .filter_map(|rest| rest.split(['"', '<', ' ', '\n']).next())
        .collect()
}

/// `stable` becomes the newest exact release; any other tag passes through.
///
/// # Errors
/// [`Error::Invalid`] with a one-line hint when GitHub cannot be reached or
/// lists no exact release.
pub(super) fn resolve(tag: &str) -> Result<String> {
    if tag != "stable" {
        return Ok(tag.to_owned());
    }
    resolve_stable().map_err(|_| Error::Invalid(HINT))
}

fn resolve_stable() -> Result<String> {
    let token = std::env::var("GITHUB_TOKEN")
        .ok()
        .filter(|t| !t.trim().is_empty());
    let (status, body) = get(RELEASES_URL, token.as_deref())?;
    let tag = if status == 403 || status == 429 {
        eprintln!(
            "GitHub's release API is rate limited on this network; using the public release feed."
        );
        let (status, feed) = get(RELEASE_FEED_URL, None)?;
        if status != 200 {
            return Err(Error::Offline);
        }
        select_latest(feed_tags(&String::from_utf8_lossy(&feed)))
    } else if status == 200 {
        select_latest(api_tags(&serde_json::from_slice(&body)?))
    } else {
        return Err(Error::Offline);
    };
    tag.ok_or(Error::Protocol)
}

/// Bounded GET (2 MiB) returning status and body; no redirects.
fn get(url: &str, token: Option<&str>) -> Result<(u16, Vec<u8>)> {
    tokio::runtime::Handle::current().block_on(async {
        let mut request = openmates_sdk::tls::client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()?
            .get(url)
            .header("user-agent", "openmates-cli")
            .header("accept", "application/vnd.github+json");
        if let Some(token) = token {
            request = request.bearer_auth(token.trim());
        }
        let mut response = request.send().await?;
        let status = response.status().as_u16();
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if body.len() + chunk.len() > 2 * 1024 * 1024 {
                return Err(Error::Protocol);
            }
            body.extend_from_slice(&chunk);
        }
        Ok((status, body))
    })
}

#[cfg(test)]
#[path = "release_tag_tests.rs"]
mod tests;
