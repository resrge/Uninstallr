#[path = "src/version.rs"]
mod version;

fn main() {
    println!("cargo:rerun-if-changed=../package.json");
    println!("cargo:rerun-if-changed=Cargo.toml");
    println!("cargo:rerun-if-changed=src/version.rs");
    let root = std::path::PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR").expect("Cargo manifest directory"),
    );
    let canonical = version::read_version_file(&root.join("../package.json"))
        .unwrap_or_else(|error| panic!("Cannot read a valid helper version from package.json: {error}. Keep the complete source project together."));
    let crate_version = std::env::var("CARGO_PKG_VERSION").expect("Cargo package version");
    version::require_matching_version(&canonical, &crate_version).unwrap_or_else(|error| {
        panic!("{error} Run node scripts/sync-helper-version.cjs before building.")
    });
    println!("cargo:rustc-env=UNINSTALLR_VERSION={canonical}");
}
