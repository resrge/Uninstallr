//! Shared records and explicit, user-readable failures.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HelperError {
    pub code: String,
    pub message: String,
}

impl HelperError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for HelperError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for HelperError {}

pub type Result<T> = std::result::Result<T, HelperError>;

#[derive(Clone, Debug)]
pub struct Record {
    pub public: Value,
    pub private: Value,
}

#[derive(Clone, Debug)]
pub struct Command {
    pub argv: Vec<String>,
    pub preview: String,
    pub requires_elevation: bool,
    pub warnings: Vec<String>,
    pub env: Vec<(String, String)>,
    pub raw_commandline: Option<String>,
}

pub trait Backend {
    fn platform(&self) -> &str;
    fn demo(&self) -> bool;
    fn discover(&mut self, include_winget: bool) -> Result<(Vec<Record>, Vec<Value>)>;
    fn refresh(&mut self, record: &Record) -> Result<Option<Record>>;
    fn command(&self, record: &Record, silent: bool) -> Result<Command>;
    fn fingerprint(&self, record: &Record, command: &Command) -> Result<Value>;
    fn run(&mut self, record: &Record, command: &Command) -> Result<(i32, String)>;
    fn verify_absent(&mut self, record: &Record) -> Result<(bool, String)>;
    fn leftovers(
        &mut self,
        record: &Record,
        active_records: &[Record],
    ) -> Result<(Vec<Value>, Vec<String>)>;
}

pub fn now_iso() -> String {
    iso_timestamp(OffsetDateTime::now_utc())
}

pub fn iso_timestamp(instant: OffsetDateTime) -> String {
    instant
        .replace_nanosecond(0)
        .expect("Zero nanoseconds is valid")
        .format(&Rfc3339)
        .expect("UTC time is a valid RFC3339 timestamp")
        .replace('Z', "+00:00")
}

pub fn stable_id(source: &str, identity: &str) -> String {
    let hash = format!("{:x}", Sha256::digest(identity.as_bytes()));
    format!("{source}:{}", &hash[..24])
}

pub fn digest(value: &Value) -> String {
    // serde_json's default Map is ordered, making nested object serialization
    // deterministic. These hashes live only within one helper session.
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}

pub fn app_record(source: &str, identity: &str, name: &str) -> Record {
    Record {
        public: json!({
            "id": stable_id(source, identity), "name": name, "version": "",
            "publisher": "", "source": source, "scope": "unknown",
            "installLocation": null, "sizeBytes": null, "installedAt": null,
            "canUninstall": false, "reason": null, "tags": [], "identity": identity
        }),
        private: json!({}),
    }
}
