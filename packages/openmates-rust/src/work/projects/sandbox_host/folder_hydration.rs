//! Bounded search hydration planning over an already authorized Project manifest.
use super::{HostedResult, ProjectTree, Value, json, normalize_path, refused};
use std::collections::{BTreeMap, BTreeSet};

const MAX_LABELS: usize = 16;
const MAX_LABEL_BYTES: usize = 120;
const MIN_FILE_COUNT: usize = 501;

impl ProjectTree {
    pub(super) fn search_policy_ids(&self, ids: &[String]) -> Vec<String> {
        ids.iter()
            .filter(|id| {
                self.links.get(*id).is_some_and(|link| {
                    link.path == ".openmates/permissions.yml"
                        || link.path == ".gitignore"
                        || link.path.ends_with("/.gitignore")
                })
            })
            .cloned()
            .collect()
    }

    pub(super) fn search_folder_options(&mut self, ids: &[String]) -> HostedResult<Value> {
        if ids.len() < MIN_FILE_COUNT {
            return Ok(json!({"folders": []}));
        }
        let visible = self.visible_manifest_paths(ids)?;
        let mut counts = BTreeMap::<String, usize>::new();
        for path in visible {
            if let Some((folder, _)) = path.split_once('/') {
                if folder.len() <= MAX_LABEL_BYTES && !folder.chars().any(char::is_control) {
                    *counts.entry(folder.to_owned()).or_default() += 1;
                }
            }
        }
        let mut ranked: Vec<_> = counts.into_iter().collect();
        ranked.sort_by(|(folder_a, count_a), (folder_b, count_b)| {
            count_b.cmp(count_a).then(folder_a.cmp(folder_b))
        });
        let folders: Vec<_> = ranked
            .into_iter()
            .take(MAX_LABELS)
            .map(|(folder, _)| folder)
            .collect();
        Ok(json!({"folders": folders}))
    }

    pub(super) fn search_folder_file_ids(
        &mut self,
        ids: &[String],
        folder: &Value,
    ) -> HostedResult<Value> {
        let folder = normalize_path(folder)?;
        if ids.len() < MIN_FILE_COUNT
            || folder.contains('/')
            || folder.len() > MAX_LABEL_BYTES
            || folder.chars().any(char::is_control)
        {
            return refused("search_folder_unavailable");
        }
        let visible: BTreeSet<_> = self.visible_manifest_paths(ids)?.into_iter().collect();
        let prefix = format!("{folder}/");
        let selected: Vec<_> = ids
            .iter()
            .filter(|id| {
                self.links.get(*id).is_some_and(|link| {
                    link.path.starts_with(&prefix) && visible.contains(&link.path)
                })
            })
            .cloned()
            .collect();
        if selected.is_empty() {
            return refused("search_folder_unavailable");
        }
        let (file_ids, _) = self.hydration_ids(selected, &Value::Null);
        Ok(json!({"embed_ids": file_ids}))
    }
}
