#[path = "../src/version.rs"]
mod version;

use std::{fs, io::Write};
use tempfile::{tempdir, NamedTempFile};
use version::{read_version_file, require_matching_version, validate_version};

#[test]
fn compiled_version_matches_the_root_package_and_cargo_manifest() {
    let canonical = read_version_file(
        &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../package.json"),
    )
    .unwrap();
    assert_eq!(uninstallr_helper::VERSION, canonical);
    require_matching_version(&canonical, env!("CARGO_PKG_VERSION")).unwrap();
}

#[test]
fn valid_canonical_release_versions_keep_their_exact_spelling() {
    for value in [
        "0.1.0-alpha.2",
        "0.1.0-alpha.10+build.007",
        "1.0.0",
        "2.0.0-rc.0",
        "1.2.3+0001",
        "9007199254740991.0.0",
    ] {
        assert_eq!(validate_version(value).unwrap(), value);
    }
}

#[test]
fn invalid_or_unsafe_semver_has_no_fallback() {
    for value in [
        "",
        "broken",
        "v1.2.3",
        "01.2.3",
        "1.02.3",
        "1.2.03",
        "1.2.3-alpha.01",
        "1.2.3\n",
        " 1.2.3",
        "1.2",
        "9007199254740992.0.0",
        "1.9007199254740992.0",
        "1.2.3-alpha.9007199254740992",
        "1.2.3-alpha.999999999999999999999999999",
        "1.2.3-α",
    ] {
        assert!(validate_version(value).is_err(), "{value:?}");
    }
    assert!(validate_version(&format!("1.2.3-{}", "a".repeat(128))).is_err());
}

#[test]
fn missing_malformed_and_non_string_package_versions_stop_the_build() {
    let directory = tempdir().unwrap();
    let file = directory.path().join("package.json");
    assert!(read_version_file(&file).is_err());
    for content in [
        "[]",
        "null",
        "{",
        "{}",
        "{\"version\":123}",
        "{\"version\":null}",
        "{\"version\":\"broken\"}",
    ] {
        fs::write(&file, content).unwrap();
        assert!(read_version_file(&file).is_err(), "{content}");
    }
    fs::write(&file, [0xff, 0xfe, 0x00]).unwrap();
    assert!(read_version_file(&file).is_err());
}

#[test]
fn utf8_bom_metadata_and_later_version_changes_are_respected() {
    let mut file = NamedTempFile::new().unwrap();
    file.write_all(b"\xef\xbb\xbf{\"version\":\"1.2.3\"}")
        .unwrap();
    assert_eq!(read_version_file(file.path()).unwrap(), "1.2.3");
    fs::write(file.path(), b"{\"version\":\"1.2.4\"}").unwrap();
    assert_eq!(read_version_file(file.path()).unwrap(), "1.2.4");
}

#[test]
fn package_metadata_reads_are_bounded_and_cargo_cannot_drift_silently() {
    let file = NamedTempFile::new().unwrap();
    fs::write(file.path(), vec![b' '; 1024 * 1024 + 1]).unwrap();
    assert!(read_version_file(file.path()).unwrap_err().contains("size"));
    assert!(require_matching_version("0.1.0-alpha.2", "0.1.0-alpha.1").is_err());
    require_matching_version("0.1.0-alpha.2", "0.1.0-alpha.2").unwrap();
}
