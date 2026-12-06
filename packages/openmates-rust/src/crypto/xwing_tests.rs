//! X-Wing draft-11 Appendix C vectors and tamper/size rejection.
use super::*;
use serde_json::Value;

fn hex(value: &Value) -> Vec<u8> {
    let s = value.as_str().expect("hex string");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}

fn vectors() -> Vec<Value> {
    let file: Value = serde_json::from_str(include_str!("xwing_vectors.json")).expect("json");
    file["vectors"].as_array().expect("vectors").clone()
}

#[test]
fn draft_vectors_match_keygen_encaps_and_decaps() {
    let all = vectors();
    assert_eq!(all.len(), 3);
    for v in all {
        let seed: [u8; 32] = hex(&v["sk"]).try_into().expect("seed");
        assert_eq!(public_key(&seed).to_vec(), hex(&v["pk"]));
        let eseed: [u8; 64] = hex(&v["eseed"]).try_into().expect("eseed");
        let (ss, ct) = encapsulate_derand(&hex(&v["pk"]), &eseed).expect("encaps");
        assert_eq!(ct, hex(&v["ct"]));
        assert_eq!(ss.to_vec(), hex(&v["ss"]));
        assert_eq!(
            decapsulate(&seed, &ct).expect("decaps").to_vec(),
            hex(&v["ss"])
        );
    }
}

#[test]
fn random_round_trip_and_tamper_changes_secret() {
    let seed = generate_seed();
    let pk = public_key(&seed);
    let (ss, mut ct) = encapsulate(&pk).expect("encaps");
    assert_eq!(*decapsulate(&seed, &ct).expect("decaps"), *ss);
    ct[10] ^= 1;
    assert_ne!(*decapsulate(&seed, &ct).expect("implicit reject"), *ss);
}

#[test]
fn refuses_wrong_sizes_and_low_order_x25519() {
    let seed = generate_seed();
    let pk = public_key(&seed);
    assert!(encapsulate(&pk[..1215]).is_err());
    assert!(decapsulate(&seed, &[0u8; 1119]).is_err());
    let mut weak = pk;
    weak[1184..].fill(0);
    assert!(encapsulate(&weak).is_err());
    let (_, mut ct) = encapsulate(&pk).expect("encaps");
    ct[1088..].fill(0);
    assert!(decapsulate(&seed, &ct).is_err());
}
