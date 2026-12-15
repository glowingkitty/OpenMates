//! Stage the exact requested video clips and seal the rendered result and its Project revision.
use super::video_edit::{Clip, join};
use super::{
    Error, HOSTED_SOURCE, HostedIdentityKind, HostedResult, Key, ProjectTree, Revision,
    RevisionKind, Value, crypto, hosted_file_identity, json, normalize_path, refused, seal,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub(super) struct VideoPlan {
    clips: Vec<Clip>,
    project_key: Key,
    project_id: String,
    team_id: Option<String>,
    chat_id: String,
    operation_id: String,
    path: String,
    object_key: String,
    base_url: String,
}

impl VideoPlan {
    pub(super) fn stage(tree: &mut ProjectTree, arguments: &Value) -> HostedResult<Self> {
        let path = normalize_path(&arguments["output_path"])?;
        if !path.ends_with(".mp4") {
            return refused("video_output_requires_mp4");
        }
        let operation_id =
            uuid::Uuid::parse_str(arguments["operation_id"].as_str().ok_or(Error::Protocol)?)
                .map_err(|_| Error::Protocol)?
                .to_string();
        let base_url = arguments["s3_base_url"].as_str().ok_or(Error::Protocol)?;
        let url = reqwest::Url::parse(base_url).map_err(|_| Error::Protocol)?;
        if url.scheme() != "https"
            || !url
                .host_str()
                .is_some_and(|host| host.ends_with(".your-objectstorage.com"))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.port_or_known_default() != Some(443)
        {
            return refused("invalid_video_storage");
        }
        let object_key = arguments["object_key"].as_str().ok_or(Error::Protocol)?;
        if object_key.len() > 512
            || !object_key.ends_with(".enc")
            || object_key.split('/').any(|part| {
                part.is_empty()
                    || matches!(part, "." | "..")
                    || !part.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')
                    })
            })
        {
            return refused("invalid_video_storage");
        }
        tree.authorize_output_path(&path)?;
        let selected = arguments["clips"].as_array().ok_or(Error::Protocol)?;
        if !(2..=6).contains(&selected.len()) {
            return refused("invalid_video_clip_count");
        }
        let mut clips = Vec::with_capacity(selected.len());
        for selection in selected {
            let path = normalize_path(&selection["path"])?;
            let plan = tree.media_plan(&json!({"path": path}))?;
            if !plan["loaded"].as_bool().unwrap_or_default() {
                return refused("media_not_loaded");
            }
            let entry = tree.media.get(&path).ok_or(Error::Protocol)?;
            let start_seconds = selection["start_seconds"].as_f64().unwrap_or_default();
            if !selection["start_seconds"].is_null()
                && selection["start_seconds"].as_f64().is_none()
                || !selection["end_seconds"].is_null()
                    && selection["end_seconds"].as_f64().is_none()
            {
                return refused("invalid_video_range");
            }
            clips.push(Clip {
                content: entry.open_video(&tree.root, &path)?,
                start_seconds,
                end_seconds: selection["end_seconds"].as_f64(),
            });
        }
        Ok(Self {
            clips,
            project_key: tree.project_key.clone(),
            project_id: tree.project_id.clone(),
            team_id: tree.team_id.clone(),
            chat_id: tree.chat_id.clone(),
            operation_id,
            path,
            object_key: object_key.to_owned(),
            base_url: base_url.trim_end_matches('/').to_owned(),
        })
    }

    pub(super) fn render(self) -> HostedResult<Value> {
        let media = join(self.clips)?;
        let embed_id =
            hosted_file_identity(&self.project_key, &self.path, HostedIdentityKind::Embed)?;
        let digest = crate::work::projects::workflow_files::commitment(
            &self.project_key,
            &self.project_id,
            &self.chat_id,
            &json!({
                "operation": "create_media", "operation_id": self.operation_id, "path": self.path,
                "content": format!("{:x}", Sha256::digest(&media.ciphertext)),
            }),
        )?;
        let key = crypto::random_key();
        let name = self.path.rsplit('/').next().ok_or(Error::Protocol)?;
        let nonce_format = crate::crypto::media::MEDIA_ENCRYPTION_V2;
        let payload = Zeroizing::new(json!({
            "app_id": "videos", "type": "video", "status": "finished", "filename": name,
            "file_type": "video/mp4", "file_size": media.size, "duration_seconds": media.duration_seconds,
            "s3_base_url": self.base_url, "aes_key": STANDARD.encode(media.key.as_ref()),
            "aes_nonce": "", "encryption": nonce_format,
            "files": {"original": {"s3_key": self.object_key, "mime_type": "video/mp4", "encryption": nonce_format,
                                   "duration_seconds": media.duration_seconds}},
        }).to_string());
        let sealed = seal(&payload, &key)?;
        let meta = Zeroizing::new(
            json!({"path": self.path, "source": HOSTED_SOURCE, "embed_type": "video"}).to_string(),
        );
        let now = super::hosted::job::now_seconds();
        let revision = Revision {
            path: self.path.clone(),
            embed_id: embed_id.clone(),
            base_version: None,
            kind: RevisionKind::Create,
            transaction: json!({
                "operation_id": self.operation_id, "embed_id": embed_id,
                "project_id": self.project_id, "team_id": self.team_id, "chat_id": self.chat_id,
                "proposal_digest": digest, "expected_revision": 0,
                "head": {"encrypted_content": sealed, "encrypted_text_preview": seal(name, &key)?,
                         "status": "finished", "updated_at": now},
                "history_rows": [{"version_number": 1, "encrypted_snapshot": sealed, "created_at": now}],
                "create": {
                    "project_item_id": hosted_file_identity(&self.project_key, &self.path, HostedIdentityKind::Item)?,
                    "encrypted_type": seal("video", &key)?,
                    "target_id_encrypted": seal(&embed_id, &self.project_key)?,
                    "encrypted_display_name": seal(name, &self.project_key)?,
                    "encrypted_metadata": seal(&meta, &self.project_key)?,
                    "key_wrappers": [{"key_type": "project", "encrypted_embed_key":
                        crypto::server_fields::encrypt_bytes(key.as_ref(), &self.project_key, &[])?, "created_at": now}],
                },
            }),
        };
        Ok(json!({
            "revision": revision, "ciphertext": STANDARD.encode(&media.ciphertext),
            "size_bytes": media.size, "duration_seconds": media.duration_seconds,
        }))
    }
}
