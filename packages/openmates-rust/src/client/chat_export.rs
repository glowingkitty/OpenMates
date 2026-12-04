//! Whole-chat export for `chats download` (shared core). Builds the npm CLI
//! layout in memory: `<base>.yml`, `<base>.md`, `code/`, `transcripts/`,
//! `diagrams/` and the encrypted `files/` entries the shell fetches through
//! `download_embed_file`. Mirrors the `chats download` branch of npm `cli.ts`
//! (`serializeToYaml`, `getExtForLang`, the transcript and code projections);
//! spec assertion `cli.chat-files.download`. Writing folders/ZIPs is shell IO.
use super::chat_details::{ChatDetailsHistory, ChatDetailsOptions};
use super::chat_file_download::EmbedFileEntry;
use super::chat_files::ChatFileError;
use super::saved_chat_read::SavedChatContentMode;
use super::*;
use crate::account::imports_parse::iso_from_ms;

/// One text file of the export, with its path relative to the export root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportTextEntry {
    /// Relative path with `/` separators and no `.`/`..` segments.
    pub path: String,
    /// UTF-8 file content.
    pub content: String,
}

/// Everything `chats download` writes, before any file IO.
#[derive(Debug, Default)]
pub struct ChatExport {
    /// Canonical chat ID.
    pub chat_id: String,
    /// Decrypted title, `None` when the chat has none.
    pub title: Option<String>,
    /// `YYYY-MM-DD_HH-MM-SS_<title>`: folder/ZIP name and yml/md stem.
    pub filename_base: String,
    /// Text entries in npm order: yml, md, code, transcripts, diagrams.
    pub entries: Vec<ExportTextEntry>,
    /// Encrypted files to fetch into `files/` (shell picks unique names).
    pub files: Vec<EmbedFileEntry>,
    /// Number of code embeds written under `code/`.
    pub code_embeds: usize,
    /// Number of video transcripts written under `transcripts/`.
    pub transcript_embeds: usize,
    /// Embeds or references that could not be read.
    pub errors: Vec<ChatFileError>,
}

/// Keep a relative path inside the export root (npm `safeRelative`).
pub fn safe_relative(path: &str) -> String {
    path.replace('\\', "/")
        .split('/')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .collect::<Vec<_>>()
        .join("/")
}

/// File extension for a code embed language (npm `getExtForLang`).
pub fn ext_for_lang(language: &str) -> String {
    let lower = language.to_lowercase();
    let mapped = match lower.as_str() {
        "javascript" => "js",
        "typescript" => "ts",
        "python" => "py",
        "ruby" => "rb",
        "rust" => "rs",
        "golang" | "go" => "go",
        "java" => "java",
        "kotlin" => "kt",
        "swift" => "swift",
        "csharp" | "c#" => "cs",
        "cpp" | "c++" => "cpp",
        "c" => "c",
        "html" => "html",
        "css" => "css",
        "scss" => "scss",
        "json" => "json",
        "yaml" | "yml" => "yml",
        "xml" => "xml",
        "sql" => "sql",
        "shell" | "bash" | "sh" | "zsh" => "sh",
        "markdown" | "md" => "md",
        "dockerfile" => "dockerfile",
        "toml" => "toml",
        "ini" => "ini",
        "lua" => "lua",
        "r" => "r",
        "php" => "php",
        "perl" => "pl",
        "scala" => "scala",
        "svelte" => "svelte",
        "vue" => "vue",
        "jsx" => "jsx",
        "tsx" => "tsx",
        _ if lower.is_empty() => "txt",
        _ => return lower,
    };
    mapped.to_owned()
}

fn yaml_scalar(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => {
            let quote = s.contains(':')
                || s.contains('#')
                || s.starts_with(['{', '[', '\'', '"'])
                || ["", "true", "false", "null"].contains(&s.as_str());
            if quote {
                format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
            } else {
                s.clone()
            }
        }
        other => other.to_string(),
    }
}

/// Ordered YAML value: npm serializes object keys in insertion order, while
/// `serde_json::Map` here is sorted, so the export builds this tree instead.
#[derive(Debug, Clone)]
pub enum Yaml {
    /// A JSON scalar (null, bool, number, string).
    Scalar(Value),
    /// Keys in output order.
    Map(Vec<(String, Yaml)>),
    /// Sequence items.
    List(Vec<Yaml>),
}

/// Byte-compatible port of npm `serializeToYaml`: multi-line strings become
/// `|` blocks, list maps open with a bare `-`, scalars quote like npm.
pub fn serialize_to_yaml(data: &[(String, Yaml)], indent: usize) -> String {
    let pad = "  ".repeat(indent);
    let mut out = String::new();
    for (key, value) in data {
        match value {
            Yaml::Scalar(Value::String(s)) if s.contains('\n') => {
                out.push_str(&format!("{pad}{key}: |\n"));
                for line in s.split('\n') {
                    out.push_str(&format!("{pad}  {line}\n"));
                }
            }
            Yaml::Scalar(scalar) => out.push_str(&format!("{pad}{key}: {}\n", yaml_scalar(scalar))),
            Yaml::List(items) => {
                out.push_str(&format!("{pad}{key}:\n"));
                for item in items {
                    match item {
                        Yaml::Map(map) => {
                            out.push_str(&format!("{pad}  -\n"));
                            out.push_str(&serialize_to_yaml(map, indent + 2));
                        }
                        Yaml::Scalar(v) => out.push_str(&format!("{pad}  - {}\n", yaml_scalar(v))),
                        Yaml::List(_) => out.push_str(&format!("{pad}  - []\n")),
                    }
                }
            }
            Yaml::Map(map) => {
                out.push_str(&format!("{pad}{key}:\n"));
                out.push_str(&serialize_to_yaml(map, indent + 1));
            }
        }
    }
    out
}

fn entry(key: &str, value: Value) -> (String, Yaml) {
    (key.to_owned(), Yaml::Scalar(value))
}

/// Seconds or milliseconds (npm `< 1e12` rule) to milliseconds.
fn to_ms(value: f64) -> f64 {
    if value < 1e12 { value * 1000.0 } else { value }
}

fn iso(ms: f64) -> String {
    // A corrupt timestamp must not abort the export; npm would throw on
    // `toISOString`, Rust writes the epoch so the user still gets the chat.
    iso_from_ms(ms).unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".into())
}

/// `YYYY-MM-DD_HH-MM-SS_<title>` with reserved characters removed and the
/// title cut to 50 characters (npm and the web export share this pattern).
pub fn filename_base(updated_ms: f64, title: Option<&str>) -> String {
    let stamp: String = iso(updated_ms).chars().take(19).collect();
    let stamp = stamp.replace([':', '-'], "-").replace('T', "_");
    let safe: String = title
        .unwrap_or("Untitled Chat")
        .chars()
        .filter(|c| !"<>:\"/\\|?*".contains(*c))
        .take(50)
        .collect();
    format!("{stamp}_{}", safe.trim())
}

/// Strip fenced embed JSON from a message, as npm's markdown export does.
fn strip_embed_blocks(content: &str) -> String {
    let mut out = String::new();
    let mut rest = content;
    loop {
        let start = ["```json_embed\n", "```json\n"]
            .iter()
            .filter_map(|fence| rest.find(fence).map(|i| (i, fence.len())))
            .min();
        let Some((index, fence_len)) = start else {
            break;
        };
        let body = &rest[index + fence_len..];
        let Some(end) = body.find("\n```") else { break };
        out.push_str(&rest[..index]);
        rest = &body[end + 4..];
    }
    out.push_str(rest);
    out
}

/// Transcript markdown for a `videos/get_transcript` embed, `None` when empty.
fn transcript_entry(embed_id: &str, content: &Value) -> Option<ExportTextEntry> {
    let results = content
        .get("results")
        .or_else(|| content.get("data"))
        .and_then(Value::as_array)
        .filter(|r| !r.is_empty())?;
    let mut text = String::new();
    for result in results {
        let title = result["metadata"]["title"]
            .as_str()
            .filter(|t| !t.is_empty());
        if let Some(title) = title {
            text.push_str(&format!("# {title}\n\n"));
        }
        if let Some(url) = result["url"].as_str().filter(|u| !u.is_empty()) {
            text.push_str(&format!("Source: {url}\n\n"));
        }
        let body = ["transcript", "formatted_transcript", "text", "content"]
            .iter()
            .find_map(|key| result.get(*key).filter(|v| !v.is_null()))
            .map(|v| {
                v.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| v.to_string())
            })
            .unwrap_or_default();
        text.push_str(&body);
        text.push_str("\n\n---\n\n");
    }
    let name = match results[0]["metadata"]["title"]
        .as_str()
        .filter(|t| !t.is_empty())
    {
        Some(title) => format!(
            "{}_transcript.md",
            title
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() {
                    c.to_ascii_lowercase()
                } else {
                    '_'
                })
                .collect::<String>()
        ),
        None => format!("{}_transcript.md", short(embed_id)),
    };
    Some(ExportTextEntry {
        path: format!("transcripts/{}", safe_relative(&name)),
        content: text,
    })
}

fn short(id: &str) -> String {
    id.chars().take(8).collect()
}

fn code_entry(embed_id: &str, content: &Value) -> Option<ExportTextEntry> {
    let code = content["code"]
        .as_str()
        .or_else(|| content["content"].as_str())?;
    if code.is_empty() {
        return None;
    }
    let language = content["language"].as_str().unwrap_or("text");
    let fallback = format!("{}.{}", short(embed_id), ext_for_lang(language));
    let wanted = content["file_path"]
        .as_str()
        .or_else(|| content["filename"].as_str())
        .unwrap_or(&fallback);
    let path = Some(safe_relative(wanted))
        .filter(|p| !p.is_empty())
        .unwrap_or(fallback);
    Some(ExportTextEntry {
        path: format!("code/{path}"),
        content: code.to_owned(),
    })
}

impl Client {
    /// Read the whole chat (all history pages) and every embed it references
    /// (IDs, `embed_ref` slugs, children, inputs) and build the export. No file
    /// is fetched or written here; `files` lists what the shell downloads.
    ///
    /// # Errors
    /// Chat read/decryption errors and `Error::Forbidden` when the read was
    /// not admitted for this profile. Single unreadable embeds become `errors`.
    pub async fn chat_export(&mut self, chat_id: &str) -> Result<ChatExport> {
        let read = self
            .read_chat_details(
                chat_id,
                ChatDetailsOptions {
                    history: ChatDetailsHistory::Full,
                    content_mode: SavedChatContentMode::Stored,
                },
            )
            .await?;
        read.check(self)?;
        let chat = &read.chat;
        let number = |n: &Option<serde_json::Number>| n.as_ref().and_then(|v| v.as_f64());
        let updated_ms = number(&chat.updated_at)
            .map(to_ms)
            .unwrap_or_else(|| now_ms() as f64);
        let base = filename_base(updated_ms, chat.title.as_deref());

        let mut yaml_messages = vec![];
        let mut markdown = String::new();
        if let Some(title) = chat.title.as_deref().filter(|t| !t.is_empty()) {
            markdown.push_str(&format!("# {title}\n\n"));
        }
        markdown.push_str(&format!("*Created: {}*\n\n---\n\n", iso(updated_ms)));
        let mut refs: Vec<String> = vec![];
        for message in &read.messages {
            let at = iso(to_ms(message.created_at.as_f64().unwrap_or(0.0)));
            let sender = message.sender_name.clone().unwrap_or_else(|| {
                if message.role == "user" {
                    "You".into()
                } else {
                    message
                        .category
                        .clone()
                        .unwrap_or_else(|| "Assistant".into())
                }
            });
            yaml_messages.push(Yaml::Map(vec![
                entry("role", json!(message.role)),
                entry("sender", json!(sender)),
                entry("model", json!(message.model_name)),
                entry("timestamp", json!(at)),
                entry("content", json!(message.content)),
            ]));
            let role = if message.role == "user" {
                "You".to_owned()
            } else {
                message
                    .sender_name
                    .clone()
                    .unwrap_or_else(|| "Assistant".into())
            };
            markdown.push_str(&format!("## {role} - {at}\n\n"));
            let cleaned = strip_embed_blocks(&message.content);
            if !cleaned.trim().is_empty() {
                markdown.push_str(&format!("{}\n\n", cleaned.trim()));
            }
            for id in message
                .embed_ids
                .iter()
                .cloned()
                .chain(super::chat_files::message_embed_ids([message
                    .content
                    .as_str()]))
            {
                if !refs.contains(&id) {
                    refs.push(id);
                }
            }
        }
        let yaml = serialize_to_yaml(
            &[
                (
                    "chat".into(),
                    Yaml::Map(vec![
                        entry("title", json!(chat.title)),
                        entry("exported_at", json!(iso(now_ms() as f64))),
                        entry("message_count", json!(read.messages.len())),
                        entry("summary", json!(chat.summary)),
                    ]),
                ),
                ("messages".into(), Yaml::List(yaml_messages)),
            ],
            0,
        );

        let chat_id = chat.id.clone();
        let title = chat.title.clone().filter(|t| !t.is_empty());
        let walk = self
            .collect_chat_embeds(&chat_id, title.as_deref().unwrap_or(""), refs)
            .await?;
        let mut export = ChatExport {
            chat_id,
            title,
            entries: vec![
                ExportTextEntry {
                    path: format!("{base}.yml"),
                    content: yaml,
                },
                ExportTextEntry {
                    path: format!("{base}.md"),
                    content: markdown,
                },
            ],
            filename_base: base,
            files: walk.result.downloads,
            errors: walk.result.errors,
            ..ChatExport::default()
        };
        let (mut code, mut transcripts, mut diagrams) = (vec![], vec![], vec![]);
        for (embed_id, kind, content) in &walk.items {
            match kind.as_str() {
                "code" => code.extend(code_entry(embed_id, content)),
                "diagram_html" | "diagrams-html" => {
                    if let Some(html) = content["html_source"].as_str().filter(|h| !h.is_empty()) {
                        diagrams.push(ExportTextEntry {
                            path: format!("diagrams/{embed_id}.html"),
                            content: html.to_owned(),
                        });
                    }
                }
                "app_skill_use"
                    if content["app_id"] == "videos"
                        && ["get_transcript", "get-transcript"]
                            .contains(&content["skill_id"].as_str().unwrap_or("")) =>
                {
                    transcripts.extend(transcript_entry(embed_id, content));
                }
                _ => {}
            }
        }
        export.code_embeds = code.len();
        export.transcript_embeds = transcripts.len();
        export.entries.extend(code);
        export.entries.extend(transcripts);
        export.entries.extend(diagrams);
        Ok(export)
    }
}

#[cfg(test)]
#[path = "chat_export_tests.rs"]
mod tests;
