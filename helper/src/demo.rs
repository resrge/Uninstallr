//! Explicit sample mode; these records never describe or modify the host.
use crate::models::{app_record, Backend, Command, HelperError, Record, Result};
use serde_json::{json, Value};
use std::collections::BTreeSet;

pub struct DemoBackend {
    records: Vec<Record>,
    removed: BTreeSet<String>,
}

impl Default for DemoBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl DemoBackend {
    pub fn new() -> Self {
        let samples = [
            (
                "win32",
                "demo-blender",
                "Blender",
                "4.5.0",
                "Blender Foundation",
                Some(1380u64),
                "machine",
                "3D creation",
            ),
            (
                "win32",
                "demo-discord",
                "Discord",
                "1.0.9211",
                "Discord Inc.",
                Some(564),
                "user",
                "Communication",
            ),
            (
                "win32",
                "demo-firefox",
                "Mozilla Firefox",
                "144.0",
                "Mozilla",
                Some(287),
                "machine",
                "Browser",
            ),
            (
                "win32",
                "demo-obs",
                "OBS Studio",
                "31.1.0",
                "OBS Project",
                Some(416),
                "machine",
                "Streaming",
            ),
            (
                "win32",
                "demo-vlc",
                "VLC media player",
                "3.0.21",
                "VideoLAN",
                Some(174),
                "machine",
                "Media",
            ),
            (
                "win32",
                "demo-vscode",
                "Visual Studio Code",
                "1.104.0",
                "Microsoft Corporation",
                Some(467),
                "user",
                "Development",
            ),
            (
                "win32",
                "demo-steam",
                "Steam",
                "2.10",
                "Valve Corporation",
                Some(318),
                "machine",
                "Games",
            ),
            (
                "win32",
                "demo-git",
                "Git",
                "2.51.0",
                "The Git Development Community",
                Some(351),
                "machine",
                "Development",
            ),
            (
                "win32",
                "demo-7zip",
                "7-Zip",
                "25.00",
                "Igor Pavlov",
                Some(7),
                "machine",
                "Utility",
            ),
            (
                "win32",
                "demo-runtime",
                "Microsoft Visual C++ Redistributable",
                "14.44.35211",
                "Microsoft Corporation",
                Some(20),
                "machine",
                "Shared runtime",
            ),
            (
                "store",
                "demo-spotify",
                "Spotify",
                "1.2.74",
                "Spotify AB",
                Some(458),
                "user",
                "Music",
            ),
            (
                "store",
                "demo-notepad",
                "Windows Notepad",
                "11.2507.26.0",
                "Microsoft Corporation",
                Some(12),
                "user",
                "Utility",
            ),
            (
                "store",
                "demo-shell",
                "Windows Shell Experience Host",
                "10.0.26100.1",
                "Microsoft Corporation",
                Some(42),
                "user",
                "System component",
            ),
            (
                "winget",
                "demo-winget-blender",
                "BlenderFoundation.Blender",
                "4.5.0",
                "WinGet catalog",
                None,
                "unknown",
                "Alternate record",
            ),
            (
                "winget",
                "demo-winget-vlc",
                "VideoLAN.VLC",
                "3.0.21",
                "WinGet catalog",
                None,
                "unknown",
                "Alternate record",
            ),
        ];
        let records = samples
            .into_iter()
            .map(
                |(source, identity, name, version, publisher, mib, scope, tag)| {
                    let protected = matches!(identity, "demo-runtime" | "demo-shell");
                    let mut record = app_record(source, identity, name);
                    record.public["version"] = json!(version);
                    record.public["publisher"] = json!(publisher);
                    record.public["scope"] = json!(scope);
                    record.public["sizeBytes"] = json!(mib.map(|size| size * 1024 * 1024));
                    record.public["installedAt"] = json!("2026-10-18");
                    record.public["installLocation"] = if source == "win32" {
                        json!(format!("C:\\Program Files\\{name}"))
                    } else {
                        Value::Null
                    };
                    record.public["canUninstall"] = json!(!protected);
                    record.public["reason"] = if protected {
                        json!("This sample represents a protected shared or Windows component.")
                    } else {
                        Value::Null
                    };
                    record.public["tags"] = json!([tag]);
                    record
                },
            )
            .collect();
        Self {
            records,
            removed: BTreeSet::new(),
        }
    }
}

impl Backend for DemoBackend {
    fn platform(&self) -> &str {
        "demo"
    }
    fn demo(&self) -> bool {
        true
    }

    fn discover(&mut self, include_winget: bool) -> Result<(Vec<Record>, Vec<Value>)> {
        let records: Vec<_> = self
            .records
            .iter()
            .filter(|record| {
                !self
                    .removed
                    .contains(record.public["id"].as_str().unwrap_or(""))
                    && (include_winget || record.public["source"] != "winget")
            })
            .cloned()
            .collect();
        let sources = [("win32", "Desktop programs"), ("store", "Microsoft Store"), ("winget", "WinGet")]
            .into_iter().map(|(id, label)| {
                let enabled = id != "winget" || include_winget;
                json!({"id": id, "label": label, "status": if enabled { "ready" } else { "skipped" },
                    "count": records.iter().filter(|record| record.public["source"] == id).count(),
                    "message": if enabled { "Sample records only; no system scan performed." } else { "Optional alternate view is off." }})
            }).collect();
        Ok((records, sources))
    }

    fn refresh(&mut self, record: &Record) -> Result<Option<Record>> {
        let id = record.public["id"].as_str().unwrap_or("");
        Ok(self
            .records
            .iter()
            .find(|candidate| candidate.public["id"] == id && !self.removed.contains(id))
            .cloned())
    }

    fn command(&self, record: &Record, _silent: bool) -> Result<Command> {
        if record.public["canUninstall"].as_bool() != Some(true) {
            return Err(HelperError::new(
                "PROTECTED",
                record.public["reason"]
                    .as_str()
                    .unwrap_or("This sample is protected."),
            ));
        }
        Ok(Command {
            argv: vec![
                "SIMULATION".into(),
                record.public["id"].as_str().unwrap_or("").into(),
            ],
            preview: format!(
                "Simulate uninstalling {} (no system changes)",
                record.public["name"].as_str().unwrap_or("")
            ),
            requires_elevation: false,
            warnings: vec!["Demonstration only. No application or file will be changed.".into()],
            env: Vec::new(),
            raw_commandline: None,
        })
    }

    fn fingerprint(&self, record: &Record, command: &Command) -> Result<Value> {
        Ok(json!({"public": record.public, "argv": command.argv}))
    }

    fn run(&mut self, record: &Record, _command: &Command) -> Result<(i32, String)> {
        self.removed
            .insert(record.public["id"].as_str().unwrap_or("").into());
        Ok((
            0,
            "Sample operation completed. No real application was removed.".into(),
        ))
    }

    fn verify_absent(&mut self, record: &Record) -> Result<(bool, String)> {
        Ok((
            self.removed
                .contains(record.public["id"].as_str().unwrap_or("")),
            "Sample inventory updated.".into(),
        ))
    }

    fn leftovers(
        &mut self,
        record: &Record,
        _active_records: &[Record],
    ) -> Result<(Vec<Value>, Vec<String>)> {
        if !self
            .removed
            .contains(record.public["id"].as_str().unwrap_or(""))
        {
            return Ok((
                vec![],
                vec![format!(
                    "{}: uninstall this sample first to preview a leftover report.",
                    record.public["name"].as_str().unwrap_or("")
                )],
            ));
        }
        if record.public["source"] != "win32" {
            return Ok((
                vec![],
                vec![format!(
                    "{}: no sample leftover directory.",
                    record.public["name"].as_str().unwrap_or("")
                )],
            ));
        }
        Ok((
            vec![json!({
                "appId": record.public["id"], "appName": record.public["name"], "path": record.public["installLocation"],
                "kind": "directory", "confidence": "Sample only", "exists": true,
                "reason": "Simulated leftover. No filesystem inspection or deletion occurred."
            })],
            vec![],
        ))
    }
}
