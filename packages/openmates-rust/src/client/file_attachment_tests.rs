use super::*;

#[test]
fn images_and_pdfs_are_classified_case_insensitively() {
    assert_eq!(
        classify_attachment("Design.SVG", 10).unwrap(),
        AttachmentKind::Image
    );
    assert_eq!(
        classify_attachment("a.pdf", 10).unwrap(),
        AttachmentKind::Pdf
    );
}

#[test]
fn credentials_are_blocked_with_npm_wording() {
    let ext = classify_attachment("server.pem", 1)
        .unwrap_err()
        .to_string();
    assert_eq!(
        ext,
        "Blocked: .pem files may contain private keys. Use --allow-sensitive to override."
    );
    let name = classify_attachment("id_rsa", 1).unwrap_err().to_string();
    assert!(name.starts_with("Blocked: 'id_rsa' typically contains credentials."));
}

#[test]
fn oversized_and_unsupported_files_are_refused() {
    let big = classify_attachment("a.png", MAX_ATTACHMENT_BYTES + 1)
        .unwrap_err()
        .to_string();
    assert_eq!(big, "File too large (100MB > 100MB limit)");
    let exe = classify_attachment("a.exe", 1).unwrap_err().to_string();
    assert!(exe.starts_with("Unsupported file type: .exe."));
}

fn sample_upload() -> UploadFileResponse {
    super::super::upload::parse_upload_response(
        br#"{"embed_id":"e1","filename":"a.png","content_type":"image/png","content_hash":"h","files":{"original":{"s3_key":"k"}},"s3_base_url":"https://s3","aes_key":"k","aes_nonce":"n","vault_wrapped_aes_key":"v","page_count":3}"#,
    )
    .unwrap()
}

#[test]
fn upload_becomes_an_image_embed_with_the_server_embed_id() {
    let embed = upload_embed(AttachmentKind::Image, "a.png", &sample_upload());
    assert_eq!(embed.embed_id, "e1");
    assert_eq!(embed.kind, "image");
    assert_eq!(embed.status, "finished");
    let content: Value = serde_json::from_str(embed.content.as_ref().unwrap()).unwrap();
    assert_eq!(content["app_id"], "images");
    assert_eq!(content["filename"], "a.png");
    assert_eq!(content["aes_key"], "k");
    assert!(!format!("{embed:?}").contains("\"k\""));
}

#[test]
fn pdf_upload_is_processing_and_keeps_the_page_count() {
    let embed = upload_embed(AttachmentKind::Pdf, "a.pdf", &sample_upload());
    assert_eq!(embed.status, "processing");
    let content: Value = serde_json::from_str(embed.content.as_ref().unwrap()).unwrap();
    assert_eq!(content["page_count"], 3);
}
