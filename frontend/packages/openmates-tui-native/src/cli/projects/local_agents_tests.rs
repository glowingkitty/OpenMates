// contract-test: supporting surface=cli assertions=projects.local-agents.events,projects.local-agents.approval
//! Argument parsing and printing of `projects agent`.
use super::*;

fn invocation(args: &[&str]) -> Invocation {
    let all = ["openmates", "projects", "agent"]
        .iter()
        .chain(args)
        .copied();
    super::super::super::parse_from(all)
        .unwrap_or_else(|error| panic!("{error}"))
        .invocation
        .expect("an invocation")
}

fn parsed(args: &[&str]) -> Option<Request> {
    request(&invocation(args), args[0]).ok()
}

#[test]
fn start_names_the_agent_and_answers_need_one_clear_decision() {
    let start = parsed(&["start", "Garden", "--agent", "codex", "--message", "hi"]).expect("start");
    assert_eq!(
        start.command,
        Some(AgentCommand::Start {
            agent: AgentKind::Codex,
            text: "hi".into()
        })
    );
    assert!(parsed(&["start", "Garden", "--agent", "other", "--message", "hi"]).is_none());

    let answer = ["answer", "Garden", "--run", "r", "--question", "q"];
    assert!(parsed(&answer).is_none());
    assert!(parsed(&[&answer[..], &["--allow", "--decline"]].concat()).is_none());
    let allowed = parsed(&[&answer[..], &["--allow"]].concat()).expect("answer");
    assert_eq!(
        allowed.command,
        Some(AgentCommand::Answer {
            question: "q".into(),
            allow: true
        })
    );
}

#[test]
fn a_team_context_is_refused() {
    assert!(parsed(&["stop", "Garden", "--run", "r", "--team", "acme"]).is_none());
}

#[test]
fn agent_text_cannot_control_the_terminal_and_a_question_says_how_to_answer() {
    let text = line(
        &AgentEvent::Text {
            item: "a".into(),
            text: "ok\u{1b}[2J".into(),
        },
        "r",
    );
    assert!(!text.contains('\u{1b}'));
    let question = AgentEvent::Question {
        question: "q1".into(),
        action: "write".into(),
        paths: vec!["a.txt".into()],
        detail: "why".into(),
    };
    let shown = line(&question, "r1");
    assert!(shown.contains("a.txt") && shown.contains("--run r1 --question q1 --allow"));
    assert_eq!(finished(&question), Some(0));
    let command = AgentEvent::Question {
        question: "q2".into(),
        action: "run".into(),
        paths: Vec::new(),
        detail: "npm test && ls".into(),
    };
    assert!(line(&command, "r1").contains("run this command:\nnpm test && ls\n"));
}

#[test]
fn a_reached_limit_ends_with_its_own_words_and_exit_code() {
    let ended = AgentEvent::Ended {
        outcome: TurnOutcome::UsageLimit,
        message: None,
        resets_at: None,
    };
    assert!(line(&ended, "r").contains("your own subscription"));
    assert_eq!(finished(&ended), Some(1));
}
