//! Step selection and constant-time key comparison of the v2 upgrade pass.
use super::*;

#[test]
fn step_follows_the_projection_and_never_reseals_v2_only_chats() {
    assert_eq!(step(&json!({"encrypted_chat_key":"OMDM1.x"})), Step::Seal);
    assert_eq!(
        step(&json!({"encrypted_chat_key":"OMDM1.x","encrypted_chat_key_v2":"OMDM2.y"})),
        Step::Confirm
    );
    assert_eq!(
        step(&json!({"encrypted_chat_key":"OMDM2.y","encrypted_chat_key_v2":"OMDM2.y"})),
        Step::Done
    );
    assert_eq!(step(&json!({})), Step::Done);
}

#[test]
fn same_key_compares_every_byte() {
    let a = [3u8; 32];
    let mut b = a;
    assert!(same_key(&a, &b));
    b[31] ^= 1;
    assert!(!same_key(&a, &b));
}

#[test]
fn v1_view_drops_only_the_v2_copy() {
    let row = json!({"id":"c","encrypted_chat_key":"OMDM1.x","encrypted_chat_key_v2":"OMDM2.y"});
    let view = v1_view(&row);
    assert!(view.get("encrypted_chat_key_v2").is_none());
    assert_eq!(view["encrypted_chat_key"], "OMDM1.x");
}
