//! Embed file listing, naming and local decryption for chat file downloads.
use super::*;
use crate::crypto::media::encrypt_media_v2;
use base64::Engine;

fn key_b64(key: &[u8; 32]) -> String {
    base64::engine::general_purpose::STANDARD.encode(key)
}

#[test]
fn embroidery_variants_with_own_names_are_all_listed() {
    let content = json!({"aes_key": key_b64(&[7; 32]), "title": "Cat face",
    "files": {
        "dst": {"s3_key": "u/a.dst", "filename": "cat.dst", "format": "dst", "size_bytes": 900},
        "pes": {"s3_key": "u/a.pes", "filename": "cat.pes", "format": "pes"},
        "preview": {"s3_key": "u/p.webp", "filename": "cat-preview.webp"},
        "broken": {"filename": "no-key.bin"}
    }});
    let files = list_embed_files("4c076013-0940-4000-8000-000000000000", &content, None);
    let names: Vec<_> = files.iter().map(|f| f.filename.as_str()).collect();
    assert_eq!(names, ["cat.dst", "cat.pes", "cat-preview.webp"]);
    assert_eq!(files[0].size_bytes, Some(900));
    assert!(!format!("{:?}", files[0]).contains(&key_b64(&[7; 32])));
}

#[test]
fn single_output_embed_yields_only_the_original_rendition() {
    let content = json!({"aes_key": key_b64(&[1; 32]), "filename": "photo.png",
        "files": {"preview": {"s3_key": "p", "size_bytes": 10},
                  "original": {"s3_key": "o", "size_bytes": 5},
                  "full": {"s3_key": "f", "size_bytes": 50}}});
    let files = list_embed_files("abcd1234-0000-4000-8000-000000000000", &content, None);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].variant, "original");
    assert_eq!(files[0].filename, "photo.png");
}

#[test]
fn embed_without_key_or_files_has_nothing_to_download() {
    assert!(list_embed_files("x", &json!({"files": {"o": {"s3_key": "k"}}}), None).is_empty());
    assert!(list_embed_files("x", &json!({"aes_key": "k"}), None).is_empty());
}

#[test]
fn safe_filename_strips_directories_and_reserved_characters() {
    assert_eq!(safe_filename("../../etc/pa:ss*wd", "fb"), "passwd");
    assert_eq!(safe_filename("..\\..\\x.txt", "fb"), "x.txt");
    assert_eq!(safe_filename("...", "fb"), "fb");
}

#[test]
fn stored_extension_is_corrected_only_for_raster_and_document_files() {
    let png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0];
    assert_eq!(filename_for_bytes("upload.webp", &png), "upload.png");
    assert_eq!(filename_for_bytes("upload", &png), "upload.png");
    assert_eq!(filename_for_bytes("design.dst", &png), "design.dst");
    assert_eq!(
        filename_for_bytes("drawing.svg", b"  <svg xmlns='x'/>"),
        "drawing.svg"
    );
}

#[test]
fn prefixed_ciphertext_decrypts_with_and_without_the_v2_marker() {
    let key = [9u8; 32];
    let sealed = encrypt_media_v2(b"LA:cat stitches", &key).unwrap();
    for files in [
        json!({"o": {"s3_key": "k", "encryption": "aes-gcm-nonce-prefixed-v1"}}),
        json!({"o": {"s3_key": "k"}}),
    ] {
        let content = json!({"aes_key": key_b64(&key), "files": files});
        let entry = &list_embed_files("e", &content, Some("x"))[0];
        assert_eq!(
            &**decrypt_embed_file_bytes(&sealed, entry).unwrap(),
            b"LA:cat stitches"
        );
    }
    let wrong = json!({"aes_key": key_b64(&[8; 32]), "files": {"o": {"s3_key": "k"}}});
    let entry = &list_embed_files("e", &wrong, None)[0];
    assert!(matches!(
        decrypt_embed_file_bytes(&sealed, entry),
        Err(Error::Crypto)
    ));
}

#[test]
fn unknown_encryption_marker_fails_closed() {
    let content = json!({"aes_key": key_b64(&[3; 32]),
        "files": {"o": {"s3_key": "k", "encryption": "future-v9"}}});
    let entry = &list_embed_files("e", &content, None)[0];
    assert!(decrypt_embed_file_bytes(&[0; 64], entry).is_err());
}

#[test]
fn slug_aliases_map_own_and_output_refs_to_ids() {
    let content = json!({"embed_ref": "design-run-aaaaaaaaaaaa",
        "embed_ids": "11111111-1111-4111-8111-111111111111|22222222-2222-4222-8222-222222222222",
        "output_embed_refs": ["generated-design-111111111111", "generated-design-222222222222"]});
    let aliases = super::super::chat_files::embed_ref_aliases("parent-id", &content);
    assert_eq!(
        aliases[0],
        ("design-run-aaaaaaaaaaaa".into(), "parent-id".into())
    );
    assert_eq!(
        aliases[2],
        (
            "generated-design-222222222222".into(),
            "22222222-2222-4222-8222-222222222222".into()
        )
    );
}
