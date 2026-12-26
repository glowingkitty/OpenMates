//! Which older chat or new answer may be paid for: attempts, limits per account and per day.

use super::*;

const CENT: i64 = 10_000;
const LIMITS: Limits = Limits {
    older_chats: 20,
    new_answers: 0,
    account_microusd: 100 * CENT,
    day_microusd: 500 * CENT,
};

fn run(state: &str, attempts: i16, abandoned: bool) -> Run {
    Run {
        state: state.to_owned(),
        attempts,
        held_microusd: 0,
        held_day: "2026-12-26".to_owned(),
        abandoned,
    }
}

fn totals(chats: i64, account_microusd: i64, day_microusd: i64) -> Totals {
    Totals {
        chats,
        account_microusd,
        day_microusd,
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.one-retry
#[test]
fn a_new_chat_gets_its_first_attempt() {
    assert_eq!(
        decide(&LIMITS, 20, 2, None, &totals(0, 0, 0), CENT, false),
        Ok(1)
    );
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.one-retry
#[test]
fn a_finished_chat_is_paid_again_only_when_its_result_was_lost_and_only_once() {
    let none = totals(1, CENT, CENT);
    let done = run("done", 1, false);
    assert_eq!(
        decide(&LIMITS, 20, 2, Some(&done), &none, CENT, false),
        Err(Refusal::AlreadyDone)
    );
    assert_eq!(
        decide(&LIMITS, 20, 2, Some(&done), &none, CENT, true),
        Ok(2)
    );
    for state in ["done", "failed"] {
        assert_eq!(
            decide(
                &LIMITS,
                20,
                2,
                Some(&run(state, 2, false)),
                &none,
                CENT,
                true
            ),
            Err(Refusal::AlreadyDone)
        );
    }
    assert_eq!(
        decide(
            &LIMITS,
            20,
            2,
            Some(&run("failed", 1, false)),
            &none,
            CENT,
            false
        ),
        Ok(2)
    );
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.older-once
#[test]
fn an_older_chat_is_paid_once_whatever_came_of_it() {
    let once = Kind::OlderChat.attempts();
    let none = totals(1, CENT, CENT);
    assert_eq!(decide(&LIMITS, 20, once, None, &none, CENT, false), Ok(1));
    for (state, abandoned) in [("done", false), ("failed", false), ("running", true)] {
        for retry in [false, true] {
            assert_eq!(
                decide(
                    &LIMITS,
                    20,
                    once,
                    Some(&run(state, 1, abandoned)),
                    &none,
                    CENT,
                    retry
                ),
                Err(Refusal::AlreadyDone),
                "{state}"
            );
        }
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.one-retry
#[test]
fn a_running_chat_waits_until_its_call_counts_as_abandoned() {
    let none = totals(1, CENT, CENT);
    for retry in [false, true] {
        assert_eq!(
            decide(
                &LIMITS,
                20,
                2,
                Some(&run("running", 1, false)),
                &none,
                CENT,
                retry
            ),
            Err(Refusal::Running)
        );
    }
    assert_eq!(
        decide(
            &LIMITS,
            20,
            2,
            Some(&run("running", 1, true)),
            &none,
            CENT,
            false
        ),
        Ok(2)
    );
    assert_eq!(
        decide(
            &LIMITS,
            20,
            2,
            Some(&run("running", 2, true)),
            &none,
            CENT,
            true
        ),
        Err(Refusal::AlreadyDone)
    );
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
#[test]
fn the_limits_hold_to_the_last_micro_dollar() {
    let full = LIMITS.older_chats;
    assert_eq!(
        decide(&LIMITS, 20, 2, None, &totals(full - 1, 0, 0), CENT, false),
        Ok(1)
    );
    assert_eq!(
        decide(&LIMITS, 20, 2, None, &totals(full, 0, 0), CENT, false),
        Err(Refusal::AccountLimit)
    );
    // The second attempt of a counted chat adds no chat.
    let failed = run("failed", 1, false);
    assert_eq!(
        decide(
            &LIMITS,
            20,
            2,
            Some(&failed),
            &totals(full, 0, 0),
            CENT,
            false
        ),
        Ok(2)
    );
    for (account, day, refusal) in [
        (LIMITS.account_microusd - CENT, 0, None),
        (
            LIMITS.account_microusd - CENT + 1,
            0,
            Some(Refusal::AccountLimit),
        ),
        (0, LIMITS.day_microusd - CENT, None),
        (0, LIMITS.day_microusd - CENT + 1, Some(Refusal::DayLimit)),
    ] {
        assert_eq!(
            decide(&LIMITS, 20, 2, None, &totals(1, account, day), CENT, false).err(),
            refusal
        );
    }
    assert_eq!(
        decide(&LIMITS, 20, 2, None, &totals(1, 0, 0), i64::MAX, false),
        Err(Refusal::AccountLimit)
    );
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
#[test]
fn only_a_lower_case_uuid_is_an_id() {
    assert!(valid_id("0b6f3d5e-0000-4000-8000-0123456789ab"));
    for value in [
        "",
        "0b6f3d5e",
        "0B6F3D5E-0000-4000-8000-0123456789AB",
        "0b6f3d5e-0000-4000-8000-0123456789a'",
    ] {
        assert!(!valid_id(value), "{value}");
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
#[test]
fn the_limits_are_settings_and_a_broken_one_stops_the_start() {
    let unset = Limits::read(|_| None).expect("defaults");
    assert_eq!(unset, LIMITS);
    let [chats, _, account, _] = Limits::SETTINGS.map(|(name, _)| name);
    let set = Limits::read(|name| (name == chats).then(|| "30".to_owned())).expect("one set");
    assert_eq!(set.older_chats, 30);
    assert_eq!(set.account_microusd, unset.account_microusd);
    for text in ["", "-1", "1.5", "none"] {
        assert_eq!(
            Limits::read(|name| (name == account).then(|| text.to_owned())),
            Err(account),
            "{text}"
        );
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
#[test]
fn new_answers_are_off_until_their_own_count_is_set() {
    assert_eq!(Kind::NewAnswer.limit(&LIMITS), 0);
    assert_eq!(
        decide(&LIMITS, 0, 2, None, &totals(0, 0, 0), CENT, false),
        Err(Refusal::AccountLimit)
    );
}
