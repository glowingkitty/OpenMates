use super::*;

fn hidden(stand_in: &str, original: &str) -> Hidden {
    Hidden {
        stand_in: stand_in.into(),
        original: original.into(),
    }
}

#[test]
fn only_whole_words_are_hidden_and_the_longest_detail_first() {
    let details = [
        hidden("[NAME_1_ab]", "Ann"),
        hidden("[NAME_2_ab]", "Ann Lee"),
        hidden("[NAME_3_ab]", "NAME"),
        hidden("[PHONE_1_30]", "+49 30 123"),
    ];
    let stand_ins = StandIns::new(&details);
    assert_eq!(
        stand_ins.hide("Annual, Joann, Ann"),
        "Annual, Joann, [NAME_1]"
    );
    assert_eq!(stand_ins.hide("Ann Lee or Anns."), "[NAME_2] or [NAME_1]s.");
    assert_eq!(
        stand_ins.hide("[NAME_1_ab] knows Zoë"),
        "[NAME_1] knows Zoë"
    );
    assert_eq!(stand_ins.hide("call +49 30 123"), "call [PHONE_1]");
    assert_eq!(stand_ins.hide("the moon"), "the moon");
}

/// Two finds of one name are one person; another name is never the same stand-in.
#[test]
fn a_name_has_one_stand_in_and_two_names_never_share_it() {
    let details = [
        hidden("[NAME_1_ab]", "Ann"),
        hidden("[NAME_2_ab]", "Miller"),
        hidden("[NAME_3_ab]", "Tom"),
        hidden("[NAME_4_ab]", "Miller"),
        hidden("Alex", "Emma"),
    ];
    let stand_ins = StandIns::new(&details);
    let titles = stand_ins.hide("[NAME_1_ab] [NAME_2_ab] / [NAME_3_ab] [NAME_4_ab] / Alex");
    assert_eq!(
        titles,
        "[NAME_1] [NAME_2] / [NAME_3] [NAME_2] / [PRIVATE_1]"
    );
    assert_eq!(
        stand_ins.named_in("Ask Tom Miller"),
        BTreeSet::from(["Miller", "Tom"])
    );
}

/// The number of a person says nothing about the one who had it in the question before.
#[test]
fn every_question_numbers_afresh() {
    let first = [hidden("[NAME_1_ab]", "Ann"), hidden("[NAME_2_ab]", "Tom")];
    let second = [hidden("[NAME_2_ab]", "Tom")];
    assert_eq!(StandIns::new(&first).hide("Tom"), "[NAME_2]");
    assert_eq!(StandIns::new(&second).hide("[NAME_2_ab]"), "[NAME_1]");
}

/// Whatever the check left readable, hiding again never shows a word that was not there before.
#[test]
fn hiding_only_grows() {
    let details = [
        hidden("[NAME_1_ab]", "Ann"),
        hidden("[NAME_2_ab]", "Lee"),
        hidden("[NAME_3_ab]", "Ann Lee"),
        hidden("[CITY_1_ab]", "Bath"),
        hidden("Me", "Zoë"),
    ];
    let stand_ins = StandIns::new(&details);
    let checked = [
        "[NAME_1_ab] and Lee in Bath",
        "Ann [NAME_2_ab], [NAME_3_ab]s trip to [CITY_1_ab]",
        "Me, Zoë and Anns bath in Bath, Annual Lee",
        "[NAME_1_ab][NAME_2_ab] [CITY_1_ab",
    ];
    for text in checked {
        let safe = stand_ins.hide(text);
        assert!(stand_ins.named_in(&safe).is_empty(), "{safe}");
        let mut before: Vec<&str> = text.split_whitespace().collect();
        for word in safe.split_whitespace().filter(|word| !word.contains('[')) {
            let at = before.iter().position(|known| *known == word);
            let at = at.unwrap_or_else(|| panic!("{word:?} is new in {safe:?}"));
            before.remove(at);
        }
    }
}

#[test]
fn a_detail_never_shows_in_debug_output() {
    assert!(!format!("{:?}", hidden("[NAME_1_ab]", "Ann")).contains("Ann"));
}
