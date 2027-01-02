//! Scope and cursor validation and the page cut of the Project chat link reader.

use super::*;

fn link(project: char, chat: char) -> Link {
    Link {
        hashed_project_id: project.to_string().repeat(64),
        target_id_hash: chat.to_string().repeat(64),
    }
}

#[test]
fn accepts_only_a_personal_or_team_hash_as_scope() {
    let hash = "a".repeat(64);
    assert_eq!(
        parse_scope(&format!("personal:{hash}")),
        Some((PERSONAL_PAGE, hash.as_str()))
    );
    assert_eq!(
        parse_scope(&format!("team:{hash}")),
        Some((TEAM_PAGE, hash.as_str()))
    );
    for scope in ["", "personal:", "personal:abc", "admin:aa", &hash] {
        assert_eq!(parse_scope(scope), None, "{scope}");
    }
    assert_eq!(parse_scope(&format!("other:{hash}")), None);
    assert_eq!(
        parse_scope(&format!("personal:{}", hash.to_uppercase())),
        None
    );
}

#[test]
fn refuses_a_cursor_that_is_not_a_pair_of_hashes() {
    let hash = "b".repeat(64);
    let pair = format!("{hash}:{hash}");
    assert_eq!(parse_cursor(&pair), Some((hash.as_str(), hash.as_str())));
    for cursor in ["", ":", &hash, &format!("{hash}:"), &format!("{pair}:x")] {
        assert_eq!(parse_cursor(cursor), None, "{cursor}");
    }
}

#[test]
fn names_a_next_page_only_when_more_links_exist() {
    let links = vec![link('a', '1'), link('a', '2'), link('b', '1')];
    let full = into_page(links.clone(), 3);
    assert_eq!((full.links.len(), full.next_cursor), (3, None));
    let cut = into_page(links, 2);
    assert_eq!(cut.links, vec![link('a', '1'), link('a', '2')]);
    let cursor = cut.next_cursor.expect("another page exists");
    assert_eq!(
        parse_cursor(&cursor),
        Some(("a".repeat(64).as_str(), "2".repeat(64).as_str()))
    );
    assert_eq!(into_page(Vec::new(), 2).next_cursor, None);
}
