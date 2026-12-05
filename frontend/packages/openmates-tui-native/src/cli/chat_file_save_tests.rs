//! Unique naming, private no-overwrite writes and the in-process chat ZIP.
use super::*;
use std::io::Read;

#[test]
fn unique_namer_suffixes_case_insensitive_collisions() {
    let mut namer = UniqueNamer::new(["Cat.dst".to_owned()]);
    assert_eq!(namer.take("cat.dst"), "cat-2.dst");
    assert_eq!(namer.take("cat.dst"), "cat-3.dst");
    assert_eq!(namer.take("README"), "README");
    assert_eq!(namer.take("readme"), "readme-2");
}

#[test]
fn private_write_never_replaces_an_existing_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.bin");
    write_private_new(&path, b"one").unwrap();
    assert!(write_private_new(&path, b"two").is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"one");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn zip_contains_every_entry_and_leaves_no_partial_file() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("chat.zip");
    let entries = vec![
        ("chat.md".to_owned(), b"# Chat\n".to_vec()),
        ("files/cat.dst".to_owned(), vec![0x4c, 0x41, 0x3a, 0, 255]),
    ];
    assert!(write_zip(&target, &entries).is_ok());
    let names: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(names, ["chat.zip"]);
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&target).unwrap()).unwrap();
    let mut bytes = vec![];
    archive
        .by_name("files/cat.dst")
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(bytes, entries[1].1);
    assert_eq!(archive.len(), 2);
}
