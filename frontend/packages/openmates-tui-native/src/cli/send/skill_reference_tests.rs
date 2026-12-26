//! A used skill is one readable line in the terminal, also while streaming.
use super::skill_reference::SkillReferences;

const ANSWER: &str = "```json\n{\"type\": \"app_skill_use\", \"embed_id\": \"e-1\", \"app_id\": \"math\", \"skill_id\": \"calculate\"}\n```\n\n17 times 23 is 391.";
const PRINTED: &str = "[math calculate: openmates embeds show e-1]\n\n17 times 23 is 391.";

fn print(pieces: &[&str]) -> String {
    let mut references = SkillReferences::default();
    let mut text: String = pieces.iter().map(|piece| references.push(piece)).collect();
    text.push_str(&references.finish());
    text
}

// contract-test: supporting surface=cli assertions=cli.surface.semantic-parity
#[test]
fn skill_reference_becomes_one_line_however_the_answer_is_cut() {
    assert_eq!(print(&[ANSWER]), PRINTED);
    for cut in 1..ANSWER.len() {
        let (first, second) = ANSWER.split_at(cut);
        assert_eq!(print(&[first, second]), PRINTED, "cut at {cut}");
    }
    let single: Vec<String> = ANSWER.chars().map(String::from).collect();
    let single: Vec<&str> = single.iter().map(String::as_str).collect();
    assert_eq!(print(&single), PRINTED);
}

// contract-test: supporting surface=cli assertions=cli.surface.semantic-parity
#[test]
fn json_and_code_the_user_asked_for_stay_unchanged() {
    for text in [
        "```json\n{\"name\": \"Ada\"}\n```",
        "```json\n{\"type\": \"app_skill_use\"}\n```",
        "```json\n{\"type\": \"app_sk",
        "```python\nprint(1)\n```\nand `x`",
        "Two backticks ``",
    ] {
        let single: Vec<String> = text.chars().map(String::from).collect();
        let single: Vec<&str> = single.iter().map(String::as_str).collect();
        assert_eq!(print(&single), text);
    }
    // Ordinary JSON is shown while it arrives, not only at its end.
    let mut references = SkillReferences::default();
    assert_eq!(
        references.push("```json\n{\"name\": 1,"),
        "```json\n{\"name\": 1,"
    );
}
