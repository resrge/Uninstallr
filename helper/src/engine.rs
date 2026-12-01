//! ID-based inventory and single-use, expiring uninstall plans.
use crate::{
    models::{digest, iso_timestamp, now_iso, Backend, HelperError, Record, Result},
    VERSION,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    time::{Duration, Instant},
};
use time::OffsetDateTime;

const PLAN_LIFETIME: Duration = Duration::from_secs(600);
const MAX_PLANS: usize = 20;

struct ReviewedItem {
    record: Record,
    fingerprint: String,
    consumed: bool,
}

struct Plan {
    id: String,
    items: BTreeMap<String, ReviewedItem>,
    deadline: Duration,
    silent: bool,
}

pub struct Engine {
    backend: Box<dyn Backend>,
    clock: Box<dyn Fn() -> Duration>,
    inventory_records: BTreeMap<String, Record>,
    archive: BTreeMap<String, Record>,
    plans: VecDeque<Plan>,
    removed: BTreeSet<String>,
    inventory_loaded: bool,
}

impl Engine {
    pub fn new(backend: Box<dyn Backend>) -> Self {
        let start = Instant::now();
        Self::with_clock(backend, move || start.elapsed())
    }

    /// An injectable monotonic clock lets tests exercise expiration without
    /// sleeping or changing the machine's wall clock.
    pub fn with_clock(backend: Box<dyn Backend>, clock: impl Fn() -> Duration + 'static) -> Self {
        Self {
            backend,
            clock: Box::new(clock),
            inventory_records: BTreeMap::new(),
            archive: BTreeMap::new(),
            plans: VecDeque::new(),
            removed: BTreeSet::new(),
            inventory_loaded: false,
        }
    }

    pub fn handle(&mut self, method: &str, params: &Value) -> Result<Value> {
        if !params.is_object() {
            return Err(HelperError::new(
                "INVALID_ARGUMENT",
                "Request parameters must be an object.",
            ));
        }
        match method {
            "hello" => Ok(
                json!({"version": VERSION, "platform": self.backend.platform(), "demo": self.backend.demo()}),
            ),
            "inventory" => self.inventory(params),
            "plan" => self.plan(params),
            "execute" => self.execute(params),
            "scanLeftovers" => self.scan_leftovers(params),
            _ => Err(HelperError::new(
                "UNKNOWN_METHOD",
                "This helper method is not available.",
            )),
        }
    }

    fn inventory(&mut self, params: &Value) -> Result<Value> {
        let include_winget = bool_param(params, "includeWinget")?;
        let (records, sources) = self.backend.discover(include_winget)?;
        let mut inventory = BTreeMap::new();
        for record in &records {
            let id = record.public["id"].as_str().filter(|id| !id.is_empty())
                .ok_or_else(|| HelperError::new("INVALID_INVENTORY", "An installed application is missing its exact identity. Refresh the inventory."))?;
            if inventory.insert(id.to_owned(), record.clone()).is_some() {
                return Err(HelperError::new("INVALID_INVENTORY", "Two installed applications have the same exact identity. No uninstall plan was created."));
            }
        }
        self.archive.extend(inventory.clone());
        self.inventory_records = inventory;
        self.inventory_loaded = true;
        // A new inventory invalidates the user's earlier review, even when its
        // IDs happen to match. Nothing outside a confirmed plan can be run.
        self.plans.clear();
        Ok(json!({
            "platform": self.backend.platform(), "demo": self.backend.demo(), "scannedAt": now_iso(),
            "apps": records.into_iter().map(|record| record.public).collect::<Vec<_>>(), "sources": sources
        }))
    }

    fn plan(&mut self, params: &Value) -> Result<Value> {
        let ids = selected_ids(params)?;
        let silent = bool_param(params, "silent")?;
        if !self.inventory_loaded {
            return Err(HelperError::new(
                "SCAN_REQUIRED",
                "Scan installed applications before creating a plan.",
            ));
        }
        let mut records = Vec::with_capacity(ids.len());
        for id in &ids {
            let record = self.inventory_records.get(id).ok_or_else(|| HelperError::new(
                "UNKNOWN_APP", "A selected application is not in the current inventory. Refresh and select it again."))?;
            if record.public["canUninstall"].as_bool() != Some(true) {
                let reason = record.public["reason"]
                    .as_str()
                    .filter(|reason| !reason.is_empty())
                    .unwrap_or("Removal is unavailable.");
                return Err(HelperError::new(
                    "PROTECTED",
                    format!("{}: {reason}", text(record, "name")),
                ));
            }
            records.push(record.clone());
        }
        let sources: BTreeSet<&str> = records
            .iter()
            .map(|record| text(record, "source"))
            .collect();
        if sources.contains("winget") && sources.len() > 1 {
            return Err(HelperError::new("MIXED_SOURCE_BATCH", "WinGet is an alternate view of installed applications. Use WinGet by itself in a batch to avoid removing the same product twice."));
        }
        let mut product_codes = BTreeSet::new();
        for record in &records {
            if let Some(code) = msi_product_code(record) {
                if !product_codes.insert(code.clone()) {
                    return Err(HelperError::new("DUPLICATE_PRODUCT", "Two selected registry entries have the same Windows Installer product code. Select one entry and review its scope."));
                }
                let contexts = self
                    .inventory_records
                    .values()
                    .filter(|other| msi_product_code(other).as_ref() == Some(&code))
                    .count();
                if contexts > 1 {
                    return Err(HelperError::new("AMBIGUOUS_PRODUCT", "The same Windows Installer product code appears in more than one installed context. Use Windows Settings or the vendor uninstaller to select the intended installation."));
                }
            }
        }

        let mut items = Vec::with_capacity(records.len());
        let mut private_items = BTreeMap::new();
        for record in &records {
            let command = self.backend.command(record, silent)?;
            let fingerprint = digest(&self.backend.fingerprint(record, &command)?);
            items.push(json!({
                "appId": record.public["id"], "name": record.public["name"],
                "source": record.public["source"], "scope": record.public["scope"],
                "commandPreview": command.preview, "requiresElevation": command.requires_elevation,
                "warnings": command.warnings
            }));
            private_items.insert(
                text(record, "id").to_owned(),
                ReviewedItem {
                    record: record.clone(),
                    fingerprint,
                    consumed: false,
                },
            );
        }
        let mut entropy = [0u8; 32];
        getrandom::fill(&mut entropy).map_err(|_| {
            HelperError::new(
                "PLAN_RANDOMNESS_FAILED",
                "A secure review identifier could not be created. No uninstall plan was saved.",
            )
        })?;
        let plan_id = URL_SAFE_NO_PAD.encode(entropy);
        let instant = OffsetDateTime::now_utc();
        let mut warnings = vec![
            "Applications are removed one at a time. Stop remaining work leaves the running uninstaller to finish.",
            "Files and registry entries are never cleaned automatically in this alpha.",
            "This review expires after 10 minutes. A running uninstaller may finish, but remaining items require a fresh review after expiry."
        ];
        if sources.contains("winget") {
            warnings.push("WinGet catalog export cannot verify physical removal. This alpha pauses after each WinGet result for review.");
        }
        if self.backend.demo() {
            warnings = vec!["Demo mode: this plan simulates changes to sample records only."];
        }
        let public = json!({
            "planId": plan_id, "createdAt": iso_timestamp(instant),
            "expiresAt": iso_timestamp(instant + time::Duration::minutes(10)), "items": items, "warnings": warnings
        });
        let now = (self.clock)();
        self.plans.retain(|plan| plan.deadline > now);
        if self.plans.len() >= MAX_PLANS {
            self.plans.pop_front();
        }
        self.plans.push_back(Plan {
            id: plan_id,
            items: private_items,
            deadline: now + PLAN_LIFETIME,
            silent,
        });
        Ok(public)
    }

    fn execute(&mut self, params: &Value) -> Result<Value> {
        let (Some(plan_id), Some(app_id)) = (params["planId"].as_str(), params["appId"].as_str())
        else {
            return Err(HelperError::new(
                "INVALID_ARGUMENT",
                "A plan ID and application ID are required.",
            ));
        };
        let now = (self.clock)();
        // Expiry is checked before every application, never by terminating an
        // already-running vendor uninstaller.
        self.plans.retain(|plan| plan.deadline > now);
        let plan = self.plans.iter_mut().find(|plan| plan.id == plan_id).ok_or_else(|| HelperError::new(
            "PLAN_EXPIRED", "This review expired or was invalidated by a scan. Create and confirm a new plan."))?;
        let item = plan.items.get_mut(app_id).ok_or_else(|| {
            HelperError::new(
                "UNKNOWN_APP",
                "This application was not included in the reviewed plan.",
            )
        })?;
        if item.consumed {
            return Err(HelperError::new("PLAN_USED", "This application has already been attempted. A new review is required before trying again."));
        }
        // Consume before any backend operation. A stale command, launch failure,
        // cancellation, or verification error cannot be retried without review.
        item.consumed = true;
        let record = item.record.clone();
        let fingerprint = item.fingerprint.clone();
        let silent = plan.silent;
        let mut result = json!({
            "appId": app_id, "name": record.public["name"], "status": "failed", "exitCode": null,
            "message": "", "rebootRequired": false, "startedAt": now_iso()
        });
        if let Err(error) =
            self.execute_reviewed(app_id, &record, &fingerprint, silent, &mut result)
        {
            result["status"] = json!("failed");
            result["message"] = json!(format!("{}: {}", error.code, error.message));
        }
        result["finishedAt"] = json!(now_iso());
        Ok(result)
    }

    fn execute_reviewed(
        &mut self,
        app_id: &str,
        record: &Record,
        fingerprint: &str,
        silent: bool,
        result: &mut Value,
    ) -> Result<()> {
        let Some(fresh) = self.backend.refresh(record)? else {
            result["status"] = json!("skipped");
            result["message"] = json!("The exact installed entry disappeared before this operation. No uninstaller was launched.");
            return Ok(());
        };
        let command = self.backend.command(&fresh, silent)?;
        if digest(&self.backend.fingerprint(&fresh, &command)?) != fingerprint {
            return Err(HelperError::new("STALE_PLAN", "The installation or uninstaller changed after review. Refresh the inventory and review a new plan."));
        }
        let (code, details) = self.backend.run(&fresh, &command)?;
        result["exitCode"] = json!(code);
        match code {
            1602 | 1223 => {
                result["status"] = json!("cancelled");
                result["message"] = json!(if details.is_empty() {
                    "The uninstall operation was cancelled.".to_owned()
                } else {
                    format!("The uninstall operation was cancelled. {details}")
                });
            }
            0 | 3010 | 1641 => {
                let reboot = matches!(code, 3010 | 1641);
                result["rebootRequired"] = json!(reboot);
                let (status, mut message, confirmed) = if self.backend.demo() {
                    ("demo", details, true)
                } else {
                    let (absent, explanation) = self.backend.verify_absent(&fresh)?;
                    if absent {
                        ("removed", format!("The registered installation entry is no longer present. {explanation}"), true)
                    } else {
                        ("completed", format!("The uninstaller exited, but removal is not confirmed. {explanation}"), false)
                    }
                };
                if confirmed {
                    self.removed.insert(app_id.to_string());
                    self.inventory_records.remove(app_id);
                }
                if reboot {
                    message.push_str(" The uninstaller reported that a restart is required.");
                }
                result["status"] = json!(status);
                result["message"] = json!(message);
            }
            _ => {
                result["status"] = json!("failed");
                let suffix = if details.is_empty() {
                    String::new()
                } else {
                    format!(" {details}")
                };
                result["message"] = json!(format!(
                    "The uninstaller reported exit code {code}.{suffix}"
                ));
            }
        }
        Ok(())
    }

    fn scan_leftovers(&mut self, params: &Value) -> Result<Value> {
        let ids = selected_ids(params)?;
        let active_records: Vec<_> = self.inventory_records.values().cloned().collect();
        let mut candidates = Vec::new();
        let mut warnings = Vec::new();
        for id in ids {
            let Some(record) = self.archive.get(&id) else {
                warnings.push("An application is not known in this session. Its leftover location was not guessed.".to_string());
                continue;
            };
            if !self.removed.contains(&id) {
                warnings.push(format!(
                    "{}: no confirmed removal in this session. Leftover inspection is skipped.",
                    text(record, "name")
                ));
                continue;
            }
            let (found, notes) = self.backend.leftovers(record, &active_records)?;
            candidates.extend(found);
            warnings.extend(notes);
        }
        Ok(json!({"candidates": candidates, "warnings": warnings, "scannedAt": now_iso()}))
    }
}

fn text<'a>(record: &'a Record, field: &str) -> &'a str {
    record.public[field].as_str().unwrap_or("")
}

fn msi_product_code(record: &Record) -> Option<String> {
    let marker = &record.private["values"]["WindowsInstaller"];
    if text(record, "source") == "win32"
        && (marker.as_i64() == Some(1) || marker.as_bool() == Some(true))
    {
        Some(
            record.private["key"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase(),
        )
    } else {
        None
    }
}

fn bool_param(params: &Value, name: &str) -> Result<bool> {
    match params.get(name) {
        None => Ok(false),
        Some(Value::Bool(value)) => Ok(*value),
        _ => Err(HelperError::new(
            "INVALID_ARGUMENT",
            format!("{name} must be true or false."),
        )),
    }
}

fn selected_ids(params: &Value) -> Result<Vec<String>> {
    let invalid = || {
        HelperError::new(
            "INVALID_ARGUMENT",
            "Choose between 1 and 50 application IDs.",
        )
    };
    let values = params["appIds"]
        .as_array()
        .filter(|values| (1..=50).contains(&values.len()))
        .ok_or_else(invalid)?;
    let mut ids = Vec::with_capacity(values.len());
    let mut unique = BTreeSet::new();
    for value in values {
        let id = value
            .as_str()
            .filter(|id| (1..=160).contains(&id.chars().count()))
            .ok_or_else(invalid)?;
        if !unique.insert(id) {
            return Err(HelperError::new(
                "DUPLICATE_SELECTION",
                "An application may appear only once in a selection.",
            ));
        }
        ids.push(id.to_owned());
    }
    Ok(ids)
}
