//! Authenticated working-state checkpoints shared by successive Project sandboxes.
use super::dependency_checkpoint::DependencyCheckpoint;
use super::media::{MediaPlaceholder, SavedMedia};
use super::tree::{Entry, ProjectTree};
use super::*;
use std::collections::BTreeMap;
use zeroize::Zeroizing;

const FORMAT_VERSION: u8 = 1;
const FORMAT_CONTEXT: &[u8] = b"openmates-project-sandbox-checkpoint-v1";
const MAX_CHECKPOINT_PLAINTEXT: usize = 40 * 1024 * 1024;
const MAX_CHECKPOINT_WIRE: usize = 56 * 1024 * 1024;
const MAX_MEDIA_CACHE_BYTES: usize = 18 * 1024 * 1024;
const MAX_DEPENDENCY_CACHE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct Checkpoint {
    version: u8,
    files: BTreeMap<String, SavedFile>,
    #[serde(default)]
    media: BTreeMap<String, SavedMedia>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dependencies: Option<DependencyCheckpoint>,
}

#[derive(Serialize, Deserialize)]
struct SavedFile {
    embed_id: String,
    item_id: Option<String>,
    metadata: Value,
    wrapped_key: String,
    fields: Vec<(String, Value)>,
    version: u64,
    text: String,
    has_initial_history: bool,
}

impl ProjectTree {
    fn checkpoint_scope(&self) -> HostedResult<Vec<u8>> {
        if self.project_id.is_empty() || self.chat_id.is_empty() {
            return refused("checkpoint_scope_required");
        }
        serde_json::to_vec(&(&self.project_id, &self.team_id, &self.chat_id))
            .map_err(|_| Error::Protocol.into())
    }

    /// Encrypt the tracked working state with a key derived from the Project key.
    ///
    /// # Errors
    /// Invalid scope, a pending write, or a bundle that exceeds the wire limit.
    pub(super) fn checkpoint(&self) -> HostedResult<String> {
        let scope = self.checkpoint_scope()?;
        let key = crypto::hkdf_sha256(self.project_key.as_ref(), &scope, FORMAT_CONTEXT)?;
        let mut files = BTreeMap::new();
        let mut remaining = MAX_CHECKPOINT_PLAINTEXT - 256;
        for (path, entry) in &self.files {
            if entry.pending.is_some() {
                return refused("pending_writeback");
            }
            let Some(version) = entry.base_version else {
                continue;
            };
            if entry.base_text.len().saturating_add(path.len()) > remaining {
                continue;
            }
            let saved = SavedFile {
                embed_id: entry.embed_id.clone(),
                item_id: entry.item_id.clone(),
                metadata: entry.metadata.clone(),
                wrapped_key: crypto::server_fields::encrypt_bytes(
                    entry.embed_key.as_ref(),
                    &self.project_key,
                    &[],
                )?,
                fields: entry.fields.clone(),
                version,
                text: entry.base_text.clone(),
                has_initial_history: entry.has_initial_history,
            };
            let cost = checkpoint_entry_bytes(path, &saved)?;
            if cost <= remaining {
                remaining -= cost;
                files.insert(path.clone(), saved);
            }
        }
        let mut budget = remaining.min(MAX_MEDIA_CACHE_BYTES);
        let media_budget = budget;
        let mut media = BTreeMap::new();
        for (path, entry) in &self.media {
            if budget == 0 {
                break;
            }
            let saved =
                entry.checkpoint_state(&self.root, path, budget.saturating_sub(4096) / 4 * 3);
            let cost = checkpoint_entry_bytes(path, &saved)?;
            if cost <= budget {
                budget -= cost;
                media.insert(path.clone(), saved);
            }
        }
        let dependency_budget = remaining
            .saturating_sub(media_budget - budget)
            .min(MAX_DEPENDENCY_CACHE_BYTES);
        let dependencies =
            DependencyCheckpoint::capture(self, dependency_budget).filter(|dependencies| {
                checkpoint_entry_bytes("dependencies", dependencies)
                    .is_ok_and(|size| size <= dependency_budget)
            });
        let plaintext = Zeroizing::new(
            serde_json::to_vec(&Checkpoint {
                version: FORMAT_VERSION,
                files,
                media,
                dependencies,
            })
            .map_err(|_| Error::Protocol)?,
        );
        if plaintext.len() > MAX_CHECKPOINT_PLAINTEXT {
            return refused("checkpoint_too_large");
        }
        Ok(crypto::server_fields::encrypt_bytes(
            &plaintext, &key, &scope,
        )?)
    }

    /// Load a checkpoint into a new, empty keyed tree. The caller must
    /// reconcile the Project manifest and revision heads before using it.
    ///
    /// # Errors
    /// Scope or authentication mismatch, invalid paths, or a nonempty tree.
    pub(super) fn restore_checkpoint(&mut self, ciphertext: &str) -> HostedResult<usize> {
        if ciphertext.len() > MAX_CHECKPOINT_WIRE {
            return refused("checkpoint_too_large");
        }
        if !self.files.is_empty()
            || !self.media.is_empty()
            || !self.links.is_empty()
            || self.hydrated
            || self.needs_reconciliation
        {
            return refused("checkpoint_tree_not_empty");
        }
        let scope = self.checkpoint_scope()?;
        let key = crypto::hkdf_sha256(self.project_key.as_ref(), &scope, FORMAT_CONTEXT)?;
        let plaintext = crypto::server_fields::decrypt_bytes(ciphertext, &key, &scope)?;
        if plaintext.len() > MAX_CHECKPOINT_PLAINTEXT {
            return refused("checkpoint_too_large");
        }
        let snapshot: Checkpoint =
            serde_json::from_slice(&plaintext).map_err(|_| Error::Protocol)?;
        if snapshot.version != FORMAT_VERSION {
            return refused("checkpoint_version");
        }
        let mut files = BTreeMap::new();
        for (path, file) in snapshot.files {
            self.resolve(&path)?;
            let embed_key =
                crypto::server_fields::decrypt_bytes(&file.wrapped_key, &self.project_key, &[])?;
            files.insert(
                path,
                Entry {
                    embed_id: file.embed_id,
                    item_id: file.item_id,
                    metadata: file.metadata,
                    embed_key: key_bytes(&embed_key)?,
                    fields: file.fields,
                    base_version: Some(file.version),
                    base_text: file.text,
                    pending: None,
                    has_initial_history: file.has_initial_history,
                },
            );
        }
        for (path, file) in &files {
            self.write_disk(path, &file.base_text)?;
        }
        let mut media = BTreeMap::new();
        for (path, item) in snapshot.media {
            self.resolve(&path)?;
            media.insert(
                path.clone(),
                MediaPlaceholder::restore_state(item, &self.root, &path)?,
            );
        }
        self.files = files;
        self.media = media;
        self.pending_dependencies = snapshot.dependencies;
        self.needs_reconciliation = true;
        Ok(self.files.len() + self.media.len())
    }

    pub(super) fn restore_reconciled_dependencies(&mut self) -> Option<std::path::PathBuf> {
        if self.needs_reconciliation {
            return None;
        }
        self.pending_dependencies.take()?.restore(self)
    }
}

fn checkpoint_entry_bytes(path: &str, value: &impl Serialize) -> HostedResult<usize> {
    let encoded = Zeroizing::new(serde_json::to_vec(value).map_err(|_| Error::Protocol)?);
    // Reserve room for JSON quoting, the key and map punctuation.
    Ok(encoded.len().saturating_add(path.len() * 6 + 8))
}
