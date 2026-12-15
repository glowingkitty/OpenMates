//! One CLI seam for chat selectors. Before a session-mode handler runs, a
//! chat-id positional or `--chat` value that is not a full UUID (`last`,
//! `__last__`, short id, slug, exact or partial title) is rewritten to the
//! full UUID using the core resolver over the bounded chat metadata window the
//! CLI already uses for `chats open`. Full UUIDs never trigger a list fetch.
// contract-test: supporting surface=cli assertions=cli.surface.semantic-parity
use super::{CliError, Invocation};
use crate::{client::Client, error::Error, model::Workspace};
use openmates_sdk::client::chat_selector::{ChatCandidate, ChatSelector, ChatSelectorError};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

/// Where a command carries its chat selector.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Slot {
    Positional,
    ChatFlag,
}

/// `chats <chat-id> ...` subcommands whose first positional is the chat.
const CHAT_POSITIONAL: &[&str] = &[
    "show",
    "messages",
    "usage",
    "download",
    "fork",
    "retry",
    "rewind",
    "speak",
    "files",
    "share",
    "add-to-project",
    "remove-from-project",
    "plans",
    "tasks",
];
/// Commands whose `--chat <chat-id>` flag takes a chat selector.
const CHAT_FLAG: &[&str] = &[
    "projects settings focus activate",
    "projects settings focus deactivate",
    "projects settings command stop",
    "projects created",
    "projects undo-create",
];

fn slot(i: &Invocation) -> Option<Slot> {
    if i.path.first().map(String::as_str) == Some("chats")
        && i.path
            .get(1)
            .is_some_and(|sub| CHAT_POSITIONAL.contains(&sub.as_str()))
    {
        return Some(Slot::Positional);
    }
    CHAT_FLAG
        .contains(&i.command_path().as_str())
        .then_some(Slot::ChatFlag)
}

fn selector_text(i: &Invocation, slot: Slot) -> Option<&str> {
    match slot {
        Slot::Positional => i.positionals.first().map(String::as_str),
        Slot::ChatFlag => i.flags.get("chat").and_then(Value::as_str),
    }
}

fn with_selector(i: &Invocation, slot: Slot, id: &str) -> Invocation {
    let mut next = Invocation {
        path: i.path.clone(),
        positionals: i.positionals.clone(),
        flags: i.flags.clone(),
    };
    match slot {
        Slot::Positional => next.positionals[0] = id.to_owned(),
        Slot::ChatFlag => {
            next.flags
                .insert("chat".into(), Value::String(id.to_owned()));
        }
    }
    next
}

fn contract(error: ChatSelectorError) -> CliError {
    match error {
        ChatSelectorError::Empty => CliError::Invalid(error.message()),
        other => CliError::Contract {
            code: other.code(),
            message: other.message(),
        },
    }
}

async fn candidates(
    client: &mut Client,
    cancel: &CancellationToken,
) -> Result<Vec<ChatCandidate>, CliError> {
    async fn guarded<T>(
        cancel: &CancellationToken,
        future: impl Future<Output = Result<T, Error>>,
    ) -> Result<T, CliError> {
        tokio::select! {
            () = cancel.cancelled() => Err(CliError::Client(Error::Cancelled)),
            result = future => result.map_err(CliError::Client),
        }
    }
    let fed = if client.has_chat_sync_cursor() {
        guarded(cancel, client.chat_list_from_feed()).await?
    } else {
        None
    };
    let items = match fed {
        Some(items) => items,
        None => {
            let items = guarded(cancel, client.list(Workspace::Chats)).await?;
            client.order_chat_list_items_now(items)
        }
    };
    Ok(items.iter().map(ChatCandidate::from_item).collect())
}

/// The invocation with its chat selector replaced by the full chat UUID, or
/// `None` when the command takes no chat selector, none was supplied (the
/// handler reports that itself) or it is already canonical.
pub(super) async fn rewrite(
    i: &Invocation,
    client: &mut Client,
    cancel: &CancellationToken,
) -> Result<Option<Invocation>, CliError> {
    // Without a session nothing can be listed: the command's own validation
    // and sign-in errors stay first, as before selectors existed.
    if client.session().is_none() {
        return Ok(None);
    }
    let Some(slot) = slot(i) else { return Ok(None) };
    let Some(raw) = selector_text(i, slot) else {
        return Ok(None);
    };
    let Ok(selector) = ChatSelector::parse(raw) else {
        return Ok(None);
    };
    let id = match &selector {
        ChatSelector::Full(id) if id == raw => return Ok(None),
        ChatSelector::Full(id) => id.clone(),
        _ => selector
            .resolve(&candidates(client, cancel).await?)
            .map_err(contract)?,
    };
    Ok(Some(with_selector(i, slot, &id)))
}

#[cfg(test)]
#[path = "chat_selector_tests.rs"]
mod tests;
