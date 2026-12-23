//! Unit tests for migration object detection and invite code shape.

use super::{plain_objects, random_digits};

#[test]
fn plain_creates_are_found_and_repeatable_ones_are_not() {
    let sql = "CREATE FUNCTION public.a_fn(x int)\nCREATE OR REPLACE FUNCTION public.b()\n  CREATE TABLE public.t (\nCREATE TABLE IF NOT EXISTS public.u (\n-- CREATE TABLE public.c (";
    let found = plain_objects(sql);
    assert_eq!(
        found,
        vec![
            (true, "public".to_owned(), "a_fn".to_owned()),
            (false, "public".to_owned(), "t".to_owned()),
        ]
    );
}

#[test]
fn invite_codes_use_three_groups_of_four_digits() {
    let code = random_digits().expect("urandom is readable");
    let groups: Vec<&str> = code.split('-').collect();
    assert_eq!(groups.len(), 3);
    assert!(groups.iter().all(|g| g.len() == 4 && g.bytes().all(|b| (b'1'..=b'9').contains(&b))));
}
