use super::*;
use serde_json::json;

fn invocation(path: &[&str], positionals: &[&str], chat: Option<&str>) -> Invocation {
    let mut i = Invocation {
        path: path.iter().map(|p| (*p).into()).collect(),
        positionals: positionals.iter().map(|p| (*p).into()).collect(),
        flags: Default::default(),
    };
    if let Some(chat) = chat {
        i.flags.insert("chat".into(), json!(chat));
    }
    i
}

#[test]
fn slots_cover_chat_positionals_and_chat_flags_only() {
    assert_eq!(
        slot(&invocation(&["chats", "files"], &["x"], None)),
        Some(Slot::Positional)
    );
    assert_eq!(
        slot(&invocation(&["chats", "tasks", "list"], &["x"], None)),
        Some(Slot::Positional)
    );
    assert_eq!(
        slot(&invocation(
            &["projects", "settings", "focus", "activate"],
            &["p"],
            Some("x")
        )),
        Some(Slot::ChatFlag)
    );
    assert_eq!(slot(&invocation(&["chats", "list"], &[], None)), None);
    assert_eq!(
        slot(&invocation(&["chats", "send"], &["hi"], Some("x"))),
        None
    );
}

#[test]
fn rewritten_invocation_replaces_only_the_selector() {
    let id = "aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa";
    let positional = with_selector(
        &invocation(&["chats", "show"], &["last", "x"], None),
        Slot::Positional,
        id,
    );
    assert_eq!(positional.positionals, [id, "x"]);
    let flagged = with_selector(
        &invocation(&["projects", "created"], &[], Some("last")),
        Slot::ChatFlag,
        id,
    );
    assert_eq!(flagged.text("chat"), Some(id));
}

#[test]
fn resolver_errors_map_to_npm_contract_wording() {
    match contract(ChatSelectorError::NotFound("zzz".into())) {
        CliError::Contract { code, message } => {
            assert_eq!(code, "chat_not_found");
            assert_eq!(message, "Chat 'zzz' not found.");
        }
        _ => panic!("expected a contract error"),
    }
    assert!(matches!(
        contract(ChatSelectorError::Empty),
        CliError::Invalid(_)
    ));
}
