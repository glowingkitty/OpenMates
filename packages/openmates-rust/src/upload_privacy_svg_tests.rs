//! SVG metadata removal follows npm upload-privacy `svg` (editor data, comments, declarations).
use super::*;

fn clean(input: &str) -> String {
    String::from_utf8(svg(input.as_bytes()).expect("valid svg")).expect("utf-8")
}

#[test]
fn removes_editor_metadata_comments_and_declaration() {
    let input = r##"<?xml version="1.0"?>
<!-- Created with Inkscape -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" inkscape:version="1.3" width="10"><metadata><author>Jane Doe</author></metadata><sodipodi:namedview pagecolor="#fff"/><path d="M0 0" inkscape:label="Layer"/></svg>"##;
    let out = clean(input);
    assert!(!out.contains("Inkscape"), "{out}");
    assert!(!out.contains("Jane Doe"));
    assert!(!out.contains("namedview"));
    assert!(!out.contains("inkscape:version"));
    assert!(!out.contains("inkscape:label"));
    assert!(!out.contains("<?xml"));
    assert!(
        out.contains(r##"<path d="M0 0" />"##) || out.contains(r##"<path d="M0 0"/>"##),
        "{out}"
    );
    assert!(out.contains(r##"width="10""##));
}

#[test]
fn keeps_svg_content_and_foreign_object_children() {
    let input = r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject><use xlink:href="#a"/><rect fill="red"/></svg>"##;
    let out = clean(input);
    assert!(out.contains("<div xmlns=\"http://www.w3.org/1999/xhtml\">hi</div>"));
    assert!(out.contains("xlink:href=\"#a\""));
    assert!(out.contains("<rect fill=\"red\"/>"));
}

#[test]
fn refuses_declarations_malformed_and_non_svg() {
    for input in [
        "<!DOCTYPE svg><svg xmlns=\"http://www.w3.org/2000/svg\"/>",
        "<!ENTITY x \"y\"><svg/>",
        "<svg xmlns=\"http://www.w3.org/2000/svg\"><g></svg>",
        "<html/>",
    ] {
        assert_eq!(svg(input.as_bytes()), Err(Malformed), "{input}");
    }
    assert_eq!(svg(&[0xff, 0xfe, 0x00]), Err(Malformed));
}

#[test]
fn filename_or_path_matches_npm_pattern() {
    for yes in [
        "href",
        "SRC",
        "docname",
        "sodipodi:docname",
        "export-filename",
        "path",
        "inkscape:path",
        "data_path",
        "Folder",
    ] {
        assert!(filename_or_path(yes), "{yes}");
    }
    for no in ["d", "fill", "label", "xpath", "version"] {
        assert!(!filename_or_path(no), "{no}");
    }
}

#[test]
fn npm_vector_keeps_filenames_paths_and_accessible_content() {
    let input = r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" viewBox="0 0 5 5" sodipodi:docname="source-design.svg" data-source-path="work/designs/source-design.svg" aria-label="Map graphic"><!-- author --><metadata><rdf>GPS XMP camera owner</rdf></metadata><title>Map graphic</title><desc>Route from A to B</desc><inkscape:namedview inkscape:foo="tracking" inkscape:export-filename="exports/map.png"/><path inkscape:label="editor label" d="M0 0L5 5"/></svg>"##;
    let out = clean(input);
    for word in ["GPS", "XMP", "author", "tracking", "editor label"] {
        assert!(!out.contains(word), "{word} in {out}");
    }
    for word in [
        "source-design.svg",
        "work/designs/source-design.svg",
        "exports/map.png",
        "Map graphic",
        "Route from A to B",
        "aria-label",
        "M0 0L5 5",
    ] {
        assert!(out.contains(word), "{word} missing in {out}");
    }
}

#[test]
fn npm_vector_strips_nested_jpeg_metadata() {
    fn segment(marker: u8, payload: &[u8]) -> Vec<u8> {
        let len = (payload.len() + 2) as u16;
        let mut out = vec![0xff, marker];
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(payload);
        out
    }
    let mut jpeg = vec![255, 216];
    jpeg.extend(segment(0xfe, b"camera owner"));
    jpeg.extend(segment(0xda, &[1, 1, 0, 0, 63, 0]));
    jpeg.extend([1, 255, 217]);
    let encoded = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    let input = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/jpeg;base64,{encoded}"/></svg>"##
    );
    let out = clean(&input);
    assert!(!out.contains("Y2FtZXJhIG93bmVy"), "{out}");
    assert!(out.contains("data:image/jpeg;base64,"));
}

#[test]
fn keeps_a_root_svg_without_namespace() {
    assert_eq!(clean("<!-- me --><svg width=\"1\"/>"), "<svg width=\"1\"/>");
}
