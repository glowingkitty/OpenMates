//! Raw Apps metadata reads for the CLI's `--json` output.
//!
//! The npm CLI prints the backend's App and skill metadata responses unchanged for
//! `apps list|info|skill-info --json`. These reads return the same validated JSON so
//! the native CLI keeps that contract; `Client::app_detail` stays the typed `Item`
//! view used by human output and the TUI.
use super::*;

impl Client {
    /// `GET /v1/apps?include_unavailable=true`: every App with all production-stage
    /// skills, regardless of provider key availability (npm `listApps`).
    pub async fn apps_metadata_json(&mut self) -> Result<Value> {
        self.require_credentials()?;
        let response = self
            .request(Method::GET, "/v1/apps?include_unavailable=true", None)
            .await?;
        if !response.is_object() {
            return Err(Error::Protocol);
        }
        Ok(response)
    }

    /// `GET /v1/apps/{app}/metadata?include_unavailable=true` (npm `getApp`).
    pub async fn app_metadata_json(&mut self, app: &str) -> Result<Value> {
        self.require_credentials()?;
        if !super::identifier(app) {
            return Err(Error::Invalid("Invalid App ID."));
        }
        let response = self
            .request(
                Method::GET,
                &format!(
                    "/v1/apps/{}/metadata?include_unavailable=true",
                    segment(app)
                ),
                None,
            )
            .await?;
        if !response.is_object() {
            return Err(Error::Protocol);
        }
        Ok(response)
    }

    /// `GET /v1/apps/{app}/skills/{skill}` (npm `getSkillInfo`). Chat-only
    /// skills (`api_config.expose_get: false`, e.g. `design/embroidery`) have no
    /// per-skill route: on HTTP 404/405 the public app metadata entry is
    /// returned with `"rest_api": false` (spec `cli.apps.skill-info-chat-only`).
    ///
    /// # Errors
    /// `Error::Invalid` for malformed IDs or a skill the app does not list.
    pub async fn app_skill_metadata_json(&mut self, app: &str, skill: &str) -> Result<Value> {
        self.require_credentials()?;
        if !super::identifier(app) || !super::identifier(skill) {
            return Err(Error::Invalid("Invalid App skill."));
        }
        let path = format!("/v1/apps/{}/skills/{}", segment(app), segment(skill));
        let mut status = None;
        let response = match self
            .request_task_headers_observed(Method::GET, &path, None, None, None, None, &mut status)
            .await
        {
            Err(_) if matches!(status, Some(404 | 405)) => {
                let metadata = self.app_metadata_json(app).await?;
                return chat_only_skill(&metadata, skill)
                    .ok_or(Error::Invalid("The requested item is unavailable."));
            }
            other => other?,
        };
        if !response.is_object() {
            return Err(Error::Protocol);
        }
        Ok(response)
    }
    /// Complete usage history for an authenticated user's canonical chat ID.
    pub async fn chat_usage_json(&mut self, chat_id: &str) -> Result<Value> {
        self.require_credentials()?;
        let chat = uuid::Uuid::parse_str(chat_id)
            .map_err(|_| Error::Invalid("Supply the full chat ID."))?;
        let path = format!("/v1/settings/usage/chat-entries?chat_id={chat}&include_archived=true");
        let value = self.request(Method::GET, &path, None).await?;
        if !value["entries"].is_array() || !value["total_credits"].is_number() {
            return Err(Error::Protocol);
        }
        Ok(value)
    }
}

/// The app metadata's entry for `skill`, marked as having no REST route.
pub(crate) fn chat_only_skill(app_metadata: &Value, skill: &str) -> Option<Value> {
    let mut entry = app_metadata["skills"]
        .as_array()?
        .iter()
        .find(|entry| entry["id"].as_str() == Some(skill))?
        .clone();
    entry
        .as_object_mut()?
        .insert("rest_api".into(), Value::Bool(false));
    Some(entry)
}

#[cfg(test)]
#[path = "apps_metadata_tests.rs"]
mod tests;
