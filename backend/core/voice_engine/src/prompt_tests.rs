//! Order and completeness of the instructions.

use serde_json::{Value, json};

use super::Prompt;
use crate::wire::PromptParts;

fn parts(change: impl FnOnce(&mut Value)) -> PromptParts {
    let mut value = json!({
        "base": {"base_ethics_instruction": "Ethics", "base_privacy_instruction": "Privacy",
                 "follow_up_instruction": "Follow", "base_capabilities_instruction": "Apps: {AVAILABLE_APPS}",
                 "base_app_deep_linking_instruction": "Deep",
                 "base_link_encouragement_instruction": "Add links",
                 "base_url_sourcing_instruction": "No invented addresses",
                 "creator_and_used_model_instruction": "You are {MODEL_NAME} ({MODEL_ID})"},
        "mates": {"cooking": "Cook"}, "voice": "Voice", "delivery": "Short", "questions": "Ask",
        "no_suggestions": "None", "suggestion_reminder": "Remind", "apps": ["web"],
        "apps_enabled": true, "suggestions": true, "wikipedia": "de", "starts": {"en": "One moment."},
    });
    change(&mut value);
    serde_json::from_value(value).expect("instruction parts")
}

#[test]
fn keeps_the_changing_part_behind_the_shared_one() {
    let prompt = Prompt::new(parts(|_| {}), false).expect("complete instructions");
    let english = prompt.context("cooking", "en", None).expect("a known Mate");
    let german = prompt.context("cooking", "de", None).expect("a known Mate");
    assert_eq!(english.stable, german.stable);
    assert!(english.stable.starts_with("Ethics\n\nPrivacy\n\nFollow"));
    assert!(english.stable.contains("Apps: web") && english.stable.contains("de.wikipedia.org"));
    assert!(
        english
            .tail
            .starts_with("Cook\n\nYou are [[MODEL_NAME]] ([[MODEL_ID]])\n\nVoice\n\nShort")
    );
    assert!(english.tail.contains("[[HANDOFF]]") && english.tail.ends_with("Remind"));
    assert!(german.tail.contains("entirely in German"));
}

#[test]
fn follows_the_account_settings_and_refuses_gaps() {
    let prompt = Prompt::new(
        parts(|value| {
            value["suggestions"] = json!(false);
            value["apps_enabled"] = json!(false);
        }),
        false,
    )
    .expect("complete instructions");
    let context = prompt.context("cooking", "en", None).expect("a known Mate");
    assert!(context.stable.contains("None") && !context.stable.contains("Follow"));
    assert!(!context.stable.contains("Deep") && !context.tail.contains("Remind"));
    assert!(prompt.context("unknown", "en", None).is_none());
    let missing = parts(|value| value["base"]["base_ethics_instruction"] = json!(""));
    assert!(Prompt::new(missing, false).is_none());
}

#[test]
fn says_which_facts_it_may_answer_from_memory() {
    for typed in [false, true] {
        let prompt = Prompt::new(parts(|_| {}), typed).expect("complete instructions");
        let tail = prompt
            .context("cooking", "en", None)
            .expect("a known Mate")
            .tail;
        assert!(tail.contains("about 550,000") && tail.contains("never say them from memory"));
    }
}

#[test]
fn names_no_page_it_never_opened_as_a_source() {
    let prompt = Prompt::new(parts(|_| {}), false).expect("complete instructions");
    let stable = prompt
        .context("cooking", "en", None)
        .expect("a known Mate")
        .stable;
    assert!(stable.contains("opened no page in this turn") && !stable.contains("Add links"));
    assert!(stable.contains("No invented addresses"));
}

#[test]
fn asks_for_a_picture_only_where_one_is_shown() {
    let plain = Prompt::new(parts(|_| {}), false).expect("complete instructions");
    let drawn = Prompt::new(parts(|value| value["pictures"] = json!(true)), false);
    let stable = |prompt: &Prompt| {
        let context = prompt.context("cooking", "en", None);
        context.expect("a known Mate").stable
    };
    assert!(!stable(&plain).contains("```answer_picture"));
    let drawn = stable(&drawn.expect("complete instructions"));
    assert!(drawn.contains("```answer_picture") && drawn.starts_with("Ethics"));
    assert!(drawn.contains("It is the very last thing you write"));
    let typed = Prompt::new(parts(|value| value["pictures"] = json!(true)), true);
    let typed = typed.expect("complete instructions");
    let tail = |prompt: &Prompt| {
        let context = prompt.context("cooking", "en", None);
        context.expect("a known Mate").tail
    };
    assert!(tail(&typed).contains("in this order") && !tail(&plain).contains("in this order"));
    let typed = stable(&typed);
    assert!(typed.contains("It stands right after the short answer"));
    assert!(!typed.contains("the very last thing"));
}

#[test]
fn a_typed_question_gets_no_instructions_for_speaking() {
    let prompt = Prompt::new(parts(|_| {}), true).expect("complete instructions");
    let context = prompt.context("cooking", "en", None).expect("a known Mate");
    for spoken in ["Voice", "Short", "hears", "ten words"] {
        assert!(!context.tail.contains(spoken), "{spoken}");
    }
    assert!(context.tail.contains("[[HANDOFF]] and nothing else"));
}
