//! OMDM2/OMTK2 hybrid seal: pyca-generated vectors, binding and tamper checks.
use super::*;
use serde_json::Value;

fn hex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}

fn xwing(index: usize, field: &str) -> Vec<u8> {
    let file: Value = serde_json::from_str(include_str!("xwing_vectors.json")).expect("json");
    hex(file["vectors"][index][field].as_str().expect("field"))
}

#[test]
fn python_vectors_seal_and_open_byte_for_byte() {
    let file: Value = serde_json::from_str(include_str!("pq_seal_vectors.json")).expect("json");
    for v in file["vectors"].as_array().expect("vectors") {
        let i = v["xwing_vector"].as_u64().expect("index") as usize;
        let prefix = v["prefix"].as_str().expect("prefix");
        let binding = hex(v["binding_hex"].as_str().expect("binding"));
        let plain = hex(v["plaintext_hex"].as_str().expect("plain"));
        let nonce: [u8; 12] = hex(v["nonce_hex"].as_str().expect("nonce"))
            .try_into()
            .expect("12");
        let eseed: [u8; 64] = xwing(i, "eseed").try_into().expect("64");
        let seed: [u8; 32] = xwing(i, "sk").try_into().expect("32");
        let envelope =
            seal_with(prefix, &xwing(i, "pk"), &binding, &plain, &eseed, &nonce).expect("seal");
        assert_eq!(envelope, v["envelope"].as_str().expect("envelope"));
        assert_eq!(
            *open(prefix, &seed, &binding, &envelope).expect("open"),
            plain
        );
        assert_eq!(
            envelope_key_id(prefix, &envelope).expect("id"),
            key_id(&xwing(i, "pk"))
        );
    }
}

#[test]
fn refuses_other_binding_prefix_recipient_and_tampering() {
    let seed = xwing::generate_seed();
    let pk = xwing::public_key(&seed);
    let envelope = seal("OMDM2.", &pk, b"team\0chat", b"secret").expect("seal");
    assert_eq!(
        *open("OMDM2.", &seed, b"team\0chat", &envelope).expect("open"),
        b"secret"
    );
    assert!(open("OMDM2.", &seed, b"team\0other", &envelope).is_err());
    assert!(open("OMTK2.", &seed, b"team\0chat", &envelope).is_err());
    assert!(open("OMDM2.", &xwing::generate_seed(), b"team\0chat", &envelope).is_err());
    let mut chars: Vec<char> = envelope.chars().collect();
    let last = chars.len() - 5;
    chars[last] = if chars[last] == 'A' { 'B' } else { 'A' };
    assert!(
        open(
            "OMDM2.",
            &seed,
            b"team\0chat",
            &chars.into_iter().collect::<String>()
        )
        .is_err()
    );
    assert!(open("OMDM2.", &seed, b"team\0chat", "OMDM2.").is_err());
}
