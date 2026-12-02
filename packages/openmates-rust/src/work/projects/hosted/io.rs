//! IO adapter of the hosted Project file executor: the effects
//! `executeHostedProjectFileJob` needs (list links, read a ciphertext head,
//! look up an exact revision receipt, commit a revision) plus the P11 link
//! moves (rename, delete), implemented over the
//! authenticated session. Mirrors the npm CLI `registerCliProjectFileExecutor`
//! adapter (`readEncryptedProjectFile`, `getProjectFileRevisionReceipt`,
//! `commitHostedProjectFileRevision`). Cookie sessions only.
use super::super::items::optional_text;
use super::*;
use crate::client::embed_user_revision::team_cipher::TeamRevisionCipher;

/// Effects of one hosted file operation. Implemented by [`ProjectIo`] and by
/// in-memory fakes in the unit tests.
pub(crate) trait HostedIo {
    /// Every hosted-file candidate link of the Project with its metadata path.
    async fn list_files(&mut self) -> HostedResult<Vec<HostedFile>>;
    /// The decrypted current head of one linked embed.
    async fn read_head(&mut self, embed_id: &str) -> HostedResult<HostedHead>;
    /// Location-tagged searchable text extracted inside the cloud workspace.
    fn document_search_text(&self, _head: &HostedHead) -> Option<Vec<(Value, String)>> {
        None
    }
    /// Text-layer search results from a loaded PDF or other native workspace asset.
    fn media_search_text(&self, _embed_id: &str) -> Option<Vec<(Value, String)>> {
        None
    }
    /// The authorized device's current Team revision key, when the scope has rotated.
    async fn revision_cipher(
        &mut self,
        _embed_id: &str,
    ) -> HostedResult<Option<TeamRevisionCipher>> {
        Ok(None)
    }
    /// The committed receipt of exactly this operation, if any.
    async fn receipt(
        &mut self,
        embed_id: &str,
        operation_id: &str,
        chat_id: &str,
        digest: &str,
    ) -> HostedResult<Option<Value>>;
    /// Publish one revision transaction and return the server result.
    async fn commit(&mut self, payload: Value) -> HostedResult<Value>;
    /// `POST /v1/projects/{id}/items/{item}/rename`; the embed is kept.
    async fn rename_link(&mut self, item_id: &str, body: Value) -> HostedResult<Value>;
    /// `DELETE /v1/projects/{id}/items/{item}`; the embed and revisions stay.
    async fn delete_link(&mut self, item_id: &str, body: Value) -> HostedResult<Value>;
}

/// Session-backed effects for one resolved Project.
/// Visible to the whole `projects` module: the sandbox change preview
/// (`sandbox_change.rs`) reads a committed head through the same effects.
pub(in crate::work::projects) struct ProjectIo<'p, 'a> {
    pub(in crate::work::projects) projects: &'p mut Projects<'a>,
    pub(in crate::work::projects) project_id: String,
    pub(in crate::work::projects) key: Key,
}

impl ProjectIo<'_, '_> {
    fn active(&self) -> HostedResult<()> {
        if self.projects.operation_cancel.is_cancelled() {
            return Err(HostedFileError::Core(Error::Cancelled));
        }
        Ok(self.projects.backend.verify_private_operation()?)
    }
}

/// npm CLI `listFiles`: embed/upload links whose metadata names a path
/// (`path ?? file_path ?? filename ?? display name`); links the hosted path
/// rule refuses are not source files and are skipped.
pub(crate) fn linked_files(items: &Value, key: &[u8; 32]) -> HostedResult<Vec<HostedFile>> {
    let mut files = Vec::new();
    for item in items
        .as_array()
        .ok_or(HostedFileError::Core(Error::Protocol))?
    {
        if !matches!(item["item_type"].as_str(), Some("embed" | "upload")) {
            continue;
        }
        let target = Zeroizing::new(optional_text(item, "target_id_encrypted", key)?);
        if target.is_empty() {
            continue;
        }
        if item["target_id_hash"]
            .as_str()
            .is_some_and(|expected| expected != hash(&target))
        {
            return Err(HostedFileError::Core(Error::Forbidden));
        }
        let metadata_text = Zeroizing::new(optional_text(item, "encrypted_metadata", key)?);
        let metadata: Value = if metadata_text.is_empty() {
            json!({})
        } else {
            serde_json::from_str(&metadata_text)
                .map_err(|_| HostedFileError::Core(Error::Crypto))?
        };
        let display = optional_text(item, "encrypted_display_name", key)?;
        let path = ["path", "file_path", "filename"]
            .iter()
            .find_map(|field| match &metadata[*field] {
                Value::Null => None,
                value => Some(value.clone()),
            })
            .unwrap_or_else(|| {
                if item
                    .get("encrypted_display_name")
                    .is_some_and(|v| !v.is_null())
                {
                    json!(display)
                } else {
                    Value::Null
                }
            });
        // An adopted application (its folder) or test result is a Project link
        // but never a file: listing it would shadow the folder's files and let
        // a file write address the application embed.
        let non_file_link = item["link_kind"]
            .as_str()
            .is_some_and(|kind| kind != "file")
            || matches!(
                metadata["source"].as_str(),
                Some(
                    super::super::adoption::APPLICATION_SOURCE
                        | super::super::adoption::TEST_RESULT_SOURCE
                )
            );
        if !path.is_string() || non_file_link {
            continue;
        }
        match normalize_path(&path) {
            Ok(path) => files.push(HostedFile {
                embed_id: target.to_string(),
                path,
                item_id: item["project_item_id"].as_str().map(str::to_owned),
                metadata: metadata.clone(),
            }),
            Err(HostedFileError::Refused(_)) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(files)
}

/// Decode a ciphertext head projection (`/v1/embeds/{id}/encrypted`).
pub(crate) fn decode_head(
    response: &Value,
    embed_id: &str,
    project_id: &str,
    project_key: &[u8; 32],
) -> HostedResult<HostedHead> {
    decode_head_with(response, embed_id, project_id, project_key, None)
}

fn decode_head_with(
    response: &Value,
    embed_id: &str,
    project_id: &str,
    project_key: &[u8; 32],
    team_plain: Option<Zeroizing<String>>,
) -> HostedResult<HostedHead> {
    let embed = response
        .get("embed")
        .filter(|e| e.is_object())
        .ok_or(HostedFileError::Core(Error::Protocol))?;
    if embed["embed_id"].as_str().is_some_and(|id| id != embed_id) {
        return Err(HostedFileError::Core(Error::Forbidden));
    }
    let wrapper = response["embed_keys"].as_array().and_then(|rows| {
        rows.iter().find(|row| {
            row["key_type"] == "project"
                && row["encrypted_embed_key"].is_string()
                && row["hashed_project_id"]
                    .as_str()
                    .is_none_or(|h| h == hash(project_id))
        })
    });
    // npm falls back to a chat/master wrapper from its synced cache for old
    // links. The core has no such cache read here, so the file waits instead.
    let Some(wrapper) = wrapper else {
        return refused("file_key_unavailable");
    };
    let raw = crypto::server_fields::decrypt_bytes(
        string(wrapper, "encrypted_embed_key")?,
        project_key,
        &[],
    )?;
    let embed_key = key_bytes(&raw)?;
    let cipher = embed["encrypted_content"]
        .as_str()
        .ok_or(HostedFileError::Refused("file_key_unavailable"))?;
    let plain = match team_plain {
        Some(plain) => plain,
        None => Zeroizing::new(
            crypto::server_fields::decrypt_text(cipher, &embed_key, &[])
                .map_err(|_| HostedFileError::Refused("file_decryption_failed"))?,
        ),
    };
    // npm `toonEncodeContent` falls back to JSON text when TOON cannot encode
    // a value; readers (`parseEmbedContentObject`) accept both.
    let content = crate::work::decode_content_fields(&plain)
        .ok_or(HostedFileError::Refused("unsupported_file_content"))?;
    let revision = match &embed["version_number"] {
        Value::Null => 1,
        value => value
            .as_u64()
            .filter(|v| *v >= 1)
            .ok_or(HostedFileError::Core(Error::Protocol))?,
    };
    Ok(HostedHead {
        embed_key,
        content,
        revision,
        has_initial_history: response["has_initial_history"] == true,
    })
}

impl HostedIo for ProjectIo<'_, '_> {
    async fn list_files(&mut self) -> HostedResult<Vec<HostedFile>> {
        self.active()?;
        let route = self
            .projects
            .path(&format!("/v1/projects/{}", self.project_id), &[]);
        let response = self
            .projects
            .backend
            .request(Method::GET, &route, None, None)
            .await?;
        self.active()?;
        if response["project"]["project_id"] != self.project_id.as_str() {
            return Err(HostedFileError::Core(Error::Forbidden));
        }
        linked_files(&response["items"], &self.key)
    }

    async fn read_head(&mut self, embed_id: &str) -> HostedResult<HostedHead> {
        self.active()?;
        uuid(embed_id)?;
        let route = self.projects.path(
            &format!("/v1/embeds/{embed_id}/encrypted"),
            &[("project_id".into(), self.project_id.clone())],
        );
        let response = self
            .projects
            .backend
            .request(Method::GET, &route, None, None)
            .await?;
        self.active()?;
        let team_plain = match self.projects.filters.team_id.clone() {
            Some(team) => {
                let row = &response["embed"];
                let ciphertext = string(row, "encrypted_content")?;
                let version = row["version_number"].as_i64().unwrap_or(1);
                self.projects
                    .hosted_client()?
                    .open_team_revision_content(&team, embed_id, version, ciphertext)
                    .await?
            }
            None => None,
        };
        self.active()?;
        decode_head_with(&response, embed_id, &self.project_id, &self.key, team_plain)
    }

    async fn revision_cipher(
        &mut self,
        embed_id: &str,
    ) -> HostedResult<Option<TeamRevisionCipher>> {
        let Some(team) = self.projects.filters.team_id.clone() else {
            return Ok(None);
        };
        let cipher = self
            .projects
            .hosted_client()?
            .team_revision_cipher(&team, embed_id, None)
            .await?;
        self.active()?;
        Ok(cipher)
    }

    async fn receipt(
        &mut self,
        embed_id: &str,
        operation_id: &str,
        chat_id: &str,
        digest: &str,
    ) -> HostedResult<Option<Value>> {
        self.active()?;
        uuid(embed_id)?;
        let route = self.projects.path(
            &format!("/v1/embeds/{embed_id}/revision-receipts/{operation_id}"),
            &[
                ("project_id".into(), self.project_id.clone()),
                ("chat_id".into(), chat_id.into()),
                ("proposal_digest".into(), digest.into()),
            ],
        );
        let receipt = self
            .projects
            .hosted_client()?
            .hosted_file_optional_get(&route)
            .await?;
        self.active()?;
        Ok(receipt)
    }

    async fn commit(&mut self, payload: Value) -> HostedResult<Value> {
        self.active()?;
        let result = self
            .projects
            .hosted_client()?
            .commit_embed_revision(payload)
            .await?;
        self.active()?;
        Ok(result)
    }

    async fn rename_link(&mut self, item_id: &str, body: Value) -> HostedResult<Value> {
        self.active()?;
        uuid(item_id)?;
        let route = self.projects.path(
            &format!("/v1/projects/{}/items/{item_id}/rename", self.project_id),
            &[],
        );
        let result = self
            .projects
            .item_link_request(Method::POST, &route, body)
            .await?;
        self.active()?;
        Ok(result)
    }

    async fn delete_link(&mut self, item_id: &str, body: Value) -> HostedResult<Value> {
        self.active()?;
        uuid(item_id)?;
        let route = self.projects.path(
            &format!("/v1/projects/{}/items/{item_id}", self.project_id),
            &[],
        );
        let result = self
            .projects
            .item_link_request(Method::DELETE, &route, body)
            .await?;
        self.active()?;
        Ok(result)
    }
}
