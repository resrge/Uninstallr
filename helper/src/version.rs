//! Canonical version validation shared by the Cargo build script and its tests.
use std::{fs::File, io::Read, path::Path};

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_METADATA_BYTES: usize = 1024 * 1024;

pub fn validate_version(value: &str) -> Result<String, String> {
    if value.is_empty() || value.len() > 128 {
        return Err(
            "The package version must be a semantic version of at most 128 characters.".into(),
        );
    }
    let parsed = semver::Version::parse(value)
        .map_err(|_| "The package version is not a canonical semantic version.".to_string())?;
    if [parsed.major, parsed.minor, parsed.patch]
        .iter()
        .any(|part| *part > MAX_SAFE_INTEGER)
    {
        return Err("A version component exceeds the safe integer range.".into());
    }
    for identifier in parsed.pre.as_str().split('.') {
        if !identifier.is_empty() && identifier.bytes().all(|byte| byte.is_ascii_digit()) {
            let number = identifier.parse::<u64>().ok();
            if identifier.len() > 1 && identifier.starts_with('0')
                || number.is_none_or(|number| number > MAX_SAFE_INTEGER)
            {
                return Err("A numeric prerelease component has leading zeroes or exceeds the safe integer range.".into());
            }
        }
    }
    if parsed.to_string() != value {
        return Err("The package version is not a canonical semantic version.".into());
    }
    Ok(value.to_string())
}

pub fn read_version_file(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    let mut bytes = Vec::new();
    file.take((MAX_METADATA_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > MAX_METADATA_BYTES {
        return Err("The package metadata exceeds the supported size.".into());
    }
    let text =
        std::str::from_utf8(&bytes).map_err(|_| "package.json must be UTF-8.".to_string())?;
    let metadata: serde_json::Value =
        serde_json::from_str(text.strip_prefix('\u{feff}').unwrap_or(text))
            .map_err(|error| format!("package.json is not valid JSON: {error}"))?;
    if !metadata.is_object() {
        return Err("package.json must contain an object.".into());
    }
    let value = metadata
        .get("version")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| {
            "The package version must be a semantic version of at most 128 characters.".to_string()
        })?;
    validate_version(value)
}

pub fn require_matching_version(canonical: &str, crate_version: &str) -> Result<(), String> {
    if canonical != crate_version {
        return Err(format!(
            "Helper Cargo version {crate_version} does not match package.json version {canonical}."
        ));
    }
    Ok(())
}
