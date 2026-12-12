//! Project item rows to file facts. The embed id of a hosted file sits in a
//! Project-key-encrypted field of the item row, so only the sandbox can read
//! it; the tree remembers path, item id and link metadata per embed id and
//! adds them to the heads the server sends later.
use super::hosted::io::linked_files;
use super::tree::ProjectTree;
use super::*;
use std::collections::BTreeMap;

/// What the Project link of one embed says.
pub(super) struct Link {
    pub(super) path: String,
    pub(super) item_id: Option<String>,
    pub(super) metadata: Value,
}

impl ProjectTree {
    /// Decrypts the item rows (same rules as the hosted client's file
    /// listing), remembers each file link and returns the embed ids.
    ///
    /// # Errors
    /// Row decoding refusals (`Error::Protocol`/`Crypto`/`Forbidden`).
    pub fn register_links(&mut self, items: &Value) -> HostedResult<Vec<String>> {
        let files = linked_files(items, &self.project_key)?;
        let mut ids = Vec::with_capacity(files.len());
        for file in files {
            ids.push(file.embed_id.clone());
            self.links.insert(
                file.embed_id,
                Link {
                    path: file.path,
                    item_id: file.item_id,
                    metadata: file.metadata,
                },
            );
        }
        Ok(ids)
    }

    /// Reconcile link identities after restoring a local checkpoint. Return
    /// loaded revision numbers by opaque embed id without exposing any paths.
    pub(super) fn checkpoint_manifest(&mut self, items: &Value) -> HostedResult<Value> {
        if !self.needs_reconciliation {
            return refused("checkpoint_not_restored");
        }
        let current = linked_files(items, &self.project_key)?;
        let links: BTreeMap<_, _> = current
            .into_iter()
            .map(|file| {
                (
                    file.embed_id,
                    Link {
                        path: file.path,
                        item_id: file.item_id,
                        metadata: file.metadata,
                    },
                )
            })
            .collect();
        let stale: Vec<String> = self
            .files
            .iter()
            .filter(|(path, entry)| {
                links
                    .get(&entry.embed_id)
                    .is_none_or(|link| link.path.as_str() != path.as_str())
            })
            .map(|(path, _)| path.clone())
            .collect();
        for path in stale {
            let disk_path = self.resolve(&path)?;
            match std::fs::remove_file(disk_path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(Error::Protocol.into()),
            }
            self.files.remove(&path);
        }
        let stale_media: Vec<String> = self
            .media
            .iter()
            .filter(|(path, entry)| {
                links
                    .get(&entry.embed_id)
                    .is_none_or(|link| &link.path != *path)
            })
            .map(|(path, _)| path.clone())
            .collect();
        for path in stale_media {
            if let Some(mut item) = self.media.remove(&path) {
                item.discard(&self.root, &path)?;
            }
        }
        let mut versions = serde_json::Map::new();
        for entry in self.files.values_mut() {
            if let Some(link) = links.get(&entry.embed_id) {
                entry.metadata = link.metadata.clone();
                entry.item_id = link.item_id.clone();
                versions.insert(entry.embed_id.clone(), json!(entry.base_version));
            }
        }
        for entry in self.media.values_mut() {
            if let Some(link) = links.get(&entry.embed_id) {
                entry.metadata = link.metadata.clone();
                entry.item_id = link.item_id.clone();
                if !entry.should_load_eagerly() {
                    versions.insert(entry.embed_id.clone(), json!(entry.revision));
                }
            }
        }
        self.links = links;
        Ok(json!({"embed_ids": self.links.keys().collect::<Vec<_>>(), "loaded_versions": versions}))
    }

    /// The current manifest and known head versions must agree before reads
    /// or writes can use a restored workspace.
    pub(super) fn accept_checkpoint_heads(&mut self, versions: &Value) -> HostedResult<()> {
        if !self.needs_reconciliation {
            return refused("checkpoint_not_restored");
        }
        let known = versions.as_object().ok_or(Error::Protocol)?;
        if known.len() != self.links.len()
            || self
                .files
                .values()
                .any(|entry| !self.links.contains_key(&entry.embed_id))
        {
            return refused("checkpoint_heads_incomplete");
        }
        for (embed_id, link) in &self.links {
            let latest = known.get(embed_id).and_then(Value::as_u64);
            let loaded = self
                .files
                .get(&link.path)
                .filter(|entry| entry.embed_id == *embed_id)
                .and_then(|entry| entry.base_version)
                .or_else(|| {
                    self.media
                        .get(&link.path)
                        .filter(|entry| entry.embed_id == *embed_id)
                        .map(|entry| entry.revision)
                });
            if latest.is_none() || latest != loaded {
                return refused("checkpoint_heads_incomplete");
            }
        }
        self.needs_reconciliation = false;
        Ok(())
    }

    /// Select only the requested file and its policy dependencies, inside the sandbox.
    /// If there isn't one unambiguous linked target, hydrate the normal full scope.
    /// Previously loaded heads are retained so later hydration cannot overlay an edit.
    pub(super) fn hydration_ids(&self, ids: Vec<String>, target: &Value) -> (Vec<String>, bool) {
        let target = normalize_path(target).ok();
        let scoped = target.as_ref().is_some_and(|target| {
            self.links
                .values()
                .filter(|link| &link.path == target)
                .count()
                == 1
        });
        let remaining = ids
            .into_iter()
            .filter(|id| {
                self.links.get(id).is_some_and(|link| {
                    let loaded = self
                        .files
                        .get(&link.path)
                        .is_some_and(|entry| &entry.embed_id == id)
                        || self
                            .media
                            .get(&link.path)
                            .is_some_and(|entry| &entry.embed_id == id);
                    !loaded
                        && (!scoped
                            || target.as_ref() == Some(&link.path)
                            || link.path == ".openmates/permissions.yml"
                            || link.path == ".gitignore"
                            || link.path.ends_with("/.gitignore"))
                })
            })
            .collect();
        (remaining, scoped)
    }

    /// [`ProjectTree::apply_heads`] for raw `/v1/embeds/{id}/encrypted`
    /// responses: path, item id and metadata come from the registered links.
    /// A head whose embed was never registered fails with `unknown_embed`.
    pub fn apply_linked_heads(&mut self, heads: &[Value]) -> SyncReport {
        self.apply_linked_heads_with_mode(heads, false)
    }

    /// Initial hydration batches may overlap across requests. Keep the first
    /// loaded revision so a late batch cannot replace an in-progress edit.
    pub(super) fn apply_linked_heads_with_mode(
        &mut self,
        heads: &[Value],
        keep_loaded: bool,
    ) -> SyncReport {
        let mut report = SyncReport::default();
        let mut known = Vec::new();
        for head in heads {
            let embed_id = head["embed"]["embed_id"].as_str().unwrap_or_default();
            let Some(link) = self.links.get(embed_id).filter(|_| head.is_object()) else {
                report
                    .failed
                    .push((embed_id.to_owned(), "unknown_embed".to_owned()));
                continue;
            };
            if keep_loaded
                && (self
                    .files
                    .get(&link.path)
                    .is_some_and(|entry| entry.embed_id == embed_id)
                    || self
                        .media
                        .get(&link.path)
                        .is_some_and(|entry| entry.embed_id == embed_id))
            {
                continue;
            }
            let mut head = head.clone();
            head["path"] = json!(link.path);
            head["project_item_id"] = json!(link.item_id);
            head["metadata"] = link.metadata.clone();
            known.push(head);
        }
        let applied = self.apply_heads(&known);
        report.written += applied.written;
        report.bytes += applied.bytes;
        report.failed.extend(applied.failed);
        report
    }

    /// `{path: {embed_id, version}}` of every tracked file.
    pub fn revision_map(&self) -> Value {
        let map: serde_json::Map<String, Value> = self
            .files
            .iter()
            .map(|(path, e)| {
                (
                    path.clone(),
                    json!({"embed_id": e.embed_id, "version": e.base_version}),
                )
            })
            .collect();
        Value::Object(map)
    }
}
